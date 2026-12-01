import { Lead, Payment } from "../types";
import { compareMonthYear } from "./masks";

export interface NormalizedClientPayments {
  setupList: Payment[];
  monthlyList: Payment[];
  totalSetupInst: number;
  expectedSetupInstAmount: number;
}

/**
 * Normalizes and deduplicates a client's setup and monthly payments.
 * Shared across DashboardKPIs and ClientFinanceTab to guarantee 100% identical math everywhere.
 *
 * Important rules:
 * - Inactive clients (isActive === false) keep all historical PAID payments for accounting/repasses,
 *   but do NOT receive synthetic future/current pending monthly bills.
 * - Never uses client.updatedAt as paidDate (prevents historical payments from jumping dates when editing a lead).
 * - Uses chronological compareMonthYear() instead of alphabetical string comparison (safe across year rollovers).
 */
export function normalizeClientPayments(client: Lead): NormalizedClientPayments {
  const isInactive = client.isActive === false;
  const setupFee = Number(client.configurationFee || 0);
  const monthlyFee = Number(client.monthlyFee || 0);
  const totalSetupInst = Number(
    client.setupInstallments ||
    client.contractConfig?.setupInstallments ||
    (setupFee > 0 ? 3 : 1)
  );
  const expectedSetupInstAmount = totalSetupInst > 0
    ? Math.round((setupFee / totalSetupInst) * 100) / 100
    : setupFee;

  const rawList: Payment[] = (client.payments || []).filter(p => {
    const pDate = p.paidDate || p.dueDate || "";
    const isOld = pDate.startsWith("2023") || pDate.startsWith("2022") || pDate.startsWith("2021");
    if (isOld) return false;
    return true;
  });

  const setupList: Payment[] = [];
  const monthlyList: Payment[] = [];

  const extractCode = (link?: string) => {
    if (!link) return "";
    const match = link.match(/\/(?:c|i)\/([a-zA-Z0-9_-]+)/);
    return match ? match[1].toLowerCase() : link.replace(/https?:\/\/[^\/]+\/(c|i)\//g, "").trim().toLowerCase();
  };

  const setupCode = extractCode(client.setupPaymentLink);
  const monthlyCode = extractCode(client.monthlyPaymentLink);

  rawList.forEach((p) => {
    const pAmount = Number(p.amount || (p as any).value || 0);
    const pId = String(p.id || (p as any).asaasPaymentId || "").toLowerCase();
    const invoiceUrl = String((p as any).invoiceUrl || "").toLowerCase();
    const desc = String((p as any).description || "").toLowerCase();
    const subId = (p as any).subscription || (p as any).asaasSubscriptionId;
    const isInst = Boolean((p as any).installment || p.installmentNumber);

    let isSetup = false;

    if (p.type === "configuration") {
      isSetup = true;
    } else if (p.type === "monthly") {
      isSetup = false;
    } else if (subId || (monthlyCode && (pId.includes(monthlyCode) || invoiceUrl.includes(monthlyCode)))) {
      isSetup = false;
    } else if (isInst || (setupCode && (pId.includes(setupCode) || invoiceUrl.includes(setupCode)))) {
      isSetup = true;
    } else if (desc.includes("setup") || desc.includes("config") || desc.includes("implan") || desc.includes("taxa") || /parcela\s*(\d+)/i.test(desc)) {
      isSetup = true;
    } else if (desc.includes("mensal") || desc.includes("assinatura") || desc.includes("recorren")) {
      isSetup = false;
    } else if (setupFee > 0 && !subId && setupList.length < totalSetupInst && (Math.abs(expectedSetupInstAmount - pAmount) < (expectedSetupInstAmount * 0.25 + 5) || Math.abs(setupFee - pAmount) < (setupFee * 0.25 + 5))) {
      isSetup = true;
    } else if (monthlyFee > 0 && Math.abs(monthlyFee - pAmount) < (monthlyFee * 0.25 + 5)) {
      isSetup = false;
    } else {
      isSetup = setupFee > 0 && setupList.length < totalSetupInst;
    }

    if (isSetup) {
      setupList.push({
        ...p,
        type: "configuration",
        amount: Number(p.amount || (p as any).value || 0),
        installmentNumber: p.installmentNumber || (setupList.length + 1),
        totalInstallments: p.totalInstallments || totalSetupInst
      });
    } else {
      let resolvedMonthRef = "";
      const descMatch = (desc || "").match(/(\d{2}\/\d{4})/);
      if (descMatch) {
        resolvedMonthRef = descMatch[1];
      } else if (p.monthReference) {
        resolvedMonthRef = p.monthReference;
      } else if (p.dueDate && p.dueDate.includes("-")) {
        const parts = p.dueDate.split("-");
        resolvedMonthRef = `${parts[1]}/${parts[0]}`;
      } else if (p.status === "paid" && p.paidDate && p.paidDate.includes("-")) {
        const parts = p.paidDate.split("-");
        resolvedMonthRef = `${parts[1]}/${parts[0]}`;
      }

      monthlyList.push({
        ...p,
        type: "monthly",
        amount: (p.status !== "paid" && !(p as any).asaasPaymentId && monthlyFee > 0)
          ? monthlyFee
          : Number(p.amount || (p as any).value || 0),
        monthReference: resolvedMonthRef
      });
    }
  });

  // Deduplicate monthly invoices by monthReference
  const uniqueMonthlyByRef = new Map<string, Payment>();
  const now = new Date();
  const currentMonthYear = `${String(now.getMonth() + 1).padStart(2, "0")}/${now.getFullYear()}`;
  const hasPaidMonthly = monthlyList.some(m => m.status === "paid");

  monthlyList.forEach((m) => {
    if (m.status !== "paid") {
      if (isInactive) return;
      if (m.monthReference && compareMonthYear(m.monthReference, currentMonthYear) > 0 && hasPaidMonthly) {
        return;
      }
      if (m.dueDate) {
        const dueTime = new Date(m.dueDate).getTime();
        const diffDays = (dueTime - now.getTime()) / (1000 * 60 * 60 * 24);
        if (diffDays > 30 && hasPaidMonthly) {
          return;
        }
      }
    }

    const key = m.monthReference || (m.dueDate && m.dueDate.includes("-")
      ? `${m.dueDate.split("-")[1]}/${m.dueDate.split("-")[0]}`
      : (m as any).asaasPaymentId || m.id || "atual");
    const existing = uniqueMonthlyByRef.get(key);
    if (!existing) {
      uniqueMonthlyByRef.set(key, m);
    } else {
      const repassePaid = existing.commissionPaidToEgn || m.commissionPaidToEgn;
      const repasseDate = existing.egnRepassePaidDate || m.egnRepassePaidDate;
      const repasseProof = existing.egnRepasseProofUrl || m.egnRepasseProofUrl;
      const repasseProofName = existing.egnRepasseProofName || m.egnRepasseProofName;
      const repasseNotes = existing.egnRepasseNotes || m.egnRepasseNotes;
      const repasseBatch = existing.egnRepasseBatchId || m.egnRepasseBatchId;

      let chosen = existing;
      if (m.status === "paid" && existing.status !== "paid") {
        chosen = m;
      } else if (!(existing as any).invoiceUrl && (m as any).invoiceUrl) {
        chosen = m;
      }

      uniqueMonthlyByRef.set(key, {
        ...chosen,
        commissionPaidToEgn: repassePaid,
        egnRepassePaidDate: repasseDate,
        egnRepasseProofUrl: repasseProof,
        egnRepasseProofName: repasseProofName,
        egnRepasseNotes: repasseNotes,
        egnRepasseBatchId: repasseBatch
      });
    }
  });

  const deduplicatedMonthlyList = Array.from(uniqueMonthlyByRef.values());

  // Clean placeholder Asaas IDs on unpaid setup installments
  const cleanedSetupList = setupList.map((s, idx) => {
    const instNum = s.installmentNumber || (idx + 1);
    if (s.status !== "paid" && !(s as any).installment) {
      const { asaasPaymentId, ...rest } = s as any;
      return {
        ...rest,
        installmentNumber: instNum
      };
    }
    return {
      ...s,
      installmentNumber: instNum
    };
  });

  let finalSetupList: Payment[] = [];
  if (setupFee > 0) {
    const isGlobalSetupPaid = client.setupPaymentStatus === "paid" || client.configurationFeePaid === true;
    const isGlobalSetupPartial = client.setupPaymentStatus === "partial";
    const baseDueDateStr = client.setupDueDate || client.contractConfig?.setupDueDate;

    for (let i = 1; i <= totalSetupInst; i++) {
      const found = cleanedSetupList.find(s => s.installmentNumber === i) ||
        (cleanedSetupList[i - 1] && (!cleanedSetupList[i - 1].installmentNumber || cleanedSetupList[i - 1].installmentNumber === i) ? cleanedSetupList[i - 1] : undefined);

      if (found) {
        if (!isInactive || found.status === "paid") {
          finalSetupList.push({
            ...found,
            installmentNumber: i,
            totalInstallments: totalSetupInst
          });
        }
      } else {
        const isPaid = isGlobalSetupPaid || (isGlobalSetupPartial && i === 1);
        if (isInactive && !isPaid) continue;

        let dueDateObj: Date;
        if (baseDueDateStr) {
          const parts = baseDueDateStr.split("-");
          const bYear = parseInt(parts[0], 10);
          const bMonth = parseInt(parts[1], 10) - 1;
          const bDay = parseInt(parts[2], 10);
          dueDateObj = new Date(bYear, bMonth + (i - 1), bDay);
        } else if (client.createdAt) {
          const created = new Date(client.createdAt);
          dueDateObj = new Date(created.getFullYear(), created.getMonth() + (i - 1), created.getDate());
        } else {
          const today = new Date();
          dueDateObj = new Date(today.getFullYear(), today.getMonth() + (i - 1), today.getDate());
        }

        const dueIso = dueDateObj.toISOString().split("T")[0];
        // Stable fallback paidDate: never use client.updatedAt so editing a lead never shifts payment dates
        const stablePaidFallback = (client as any).lastPaymentDate
          ? String((client as any).lastPaymentDate).split("T")[0]
          : dueIso;

        finalSetupList.push({
          id: `setup_inst_${i}_${client.id}`,
          type: "configuration",
          dueDate: dueIso,
          amount: expectedSetupInstAmount,
          status: isPaid ? "paid" : "pending",
          installmentNumber: i,
          totalInstallments: totalSetupInst,
          paidDate: isPaid ? stablePaidFallback : undefined
        });
      }
    }

    const extras = cleanedSetupList.filter(s => s.installmentNumber && s.installmentNumber > totalSetupInst && (!isInactive || s.status === "paid"));
    if (extras.length > 0) {
      finalSetupList.push(...extras);
    }
  } else {
    finalSetupList = isInactive
      ? cleanedSetupList.filter(s => s.status === "paid")
      : [...cleanedSetupList];
  }

  deduplicatedMonthlyList.sort((a, b) => {
    const tA = new Date(a.dueDate || a.paidDate || 0).getTime();
    const tB = new Date(b.dueDate || b.paidDate || 0).getTime();
    return tB - tA;
  });

  const finalMonthlyList = [...deduplicatedMonthlyList];

  if (!isInactive) {
    const hasCurrentMonthMonthly = finalMonthlyList.some(m => {
      if (m.monthReference && m.monthReference === currentMonthYear) return true;
      if (m.dueDate && m.dueDate.includes("-")) {
        const parts = m.dueDate.split("-");
        if (`${parts[1]}/${parts[0]}` === currentMonthYear) return true;
      }
      if (m.paidDate && m.paidDate.includes("-")) {
        const parts = m.paidDate.split("-");
        if (`${parts[1]}/${parts[0]}` === currentMonthYear) return true;
      }
      return false;
    });

    if (!hasCurrentMonthMonthly && monthlyFee > 0) {
      let dueDay = 10;
      if (client.firstMonthlyDueDate && client.firstMonthlyDueDate.includes("-")) {
        dueDay = parseInt(client.firstMonthlyDueDate.split("-")[2], 10) || 10;
      } else if (client.contractConfig?.firstMonthlyDueDate && client.contractConfig.firstMonthlyDueDate.includes("-")) {
        dueDay = parseInt(client.contractConfig.firstMonthlyDueDate.split("-")[2], 10) || 10;
      } else {
        const pastMonthly = finalMonthlyList.find(m => m.dueDate || m.paidDate);
        if (pastMonthly) {
          const refDate = pastMonthly.dueDate || pastMonthly.paidDate;
          if (refDate && refDate.includes("-")) {
            dueDay = parseInt(refDate.split("-")[2], 10) || 10;
          }
        } else if (client.contractData?.signedAt) {
          dueDay = new Date(client.contractData.signedAt).getDate();
        } else if (client.createdAt) {
          dueDay = new Date(client.createdAt).getDate();
        }
      }
      const safeDay = Math.min(28, Math.max(1, dueDay));
      const curM = String(now.getMonth() + 1).padStart(2, "0");
      const curY = now.getFullYear();
      const calculatedDueDate = `${curY}-${curM}-${String(safeDay).padStart(2, "0")}`;

      finalMonthlyList.push({
        id: `monthly_${client.id}_${currentMonthYear.replace("/", "_")}`,
        type: "monthly",
        dueDate: calculatedDueDate,
        amount: monthlyFee,
        status: "pending",
        monthReference: currentMonthYear
      });
    }
  }

  finalMonthlyList.sort((a, b) => {
    const tA = new Date(a.dueDate || a.paidDate || 0).getTime();
    const tB = new Date(b.dueDate || b.paidDate || 0).getTime();
    return tB - tA;
  });

  return { setupList: finalSetupList, monthlyList: finalMonthlyList, totalSetupInst, expectedSetupInstAmount };
}

/**
 * Compresses image proofs so Firestore documents stay well under the 1MB limit while preserving readability.
 * PDFs are kept intact up to 750KB.
 */
export function compressProofFile(file: File): Promise<{ url: string; name: string }> {
  return new Promise((resolve, reject) => {
    const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (isPdf) {
      if (file.size > 750 * 1024) {
        reject(new Error("O arquivo PDF excede 750KB (limite seguro do Firebase). Salve o comprovante como imagem (print/PNG/JPG) para compactação automática."));
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => resolve({ url: reader.result as string, name: file.name });
      reader.onerror = () => reject(new Error("Erro ao ler o arquivo PDF."));
      reader.readAsDataURL(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const maxWidth = 1280;
        const maxHeight = 1800;
        let { width, height } = img;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        if (height > maxHeight) {
          width = Math.round((width * maxHeight) / height);
          height = maxHeight;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve({ url: ev.target?.result as string, name: file.name });
          return;
        }
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL("image/jpeg", 0.78);
        resolve({ url: compressed, name: file.name });
      };
      img.onerror = () => {
        resolve({ url: ev.target?.result as string, name: file.name });
      };
      img.src = ev.target?.result as string;
    };
    reader.onerror = () => reject(new Error("Erro ao ler o arquivo de imagem."));
    reader.readAsDataURL(file);
  });
}
