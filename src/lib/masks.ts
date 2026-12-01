// Mask and Commission Calculation Utilities for EBC & EGN

export const ASAAS_BOLETO_FEE = 1.99;
export const ASAAS_NOTIFICATION_FEE = 0.99;
export const ASAAS_TOTAL_TRANSACTION_FEE = Math.round((ASAAS_BOLETO_FEE + ASAAS_NOTIFICATION_FEE) * 100) / 100; // R$ 2,98 por recebimento

/**
 * Formats a raw document string into CPF (000.000.000-00) or CNPJ (00.000.000/0000-00)
 */
export function formatCpfCnpj(value: string): string {
  if (!value) return "";
  let digits = value.replace(/\D/g, "");

  if (digits.length <= 11) {
    // CPF: 000.000.000-00
    digits = digits.slice(0, 11);
    digits = digits.replace(/(\d{3})(\d)/, "$1.$2");
    digits = digits.replace(/(\d{3})(\d)/, "$1.$2");
    digits = digits.replace(/(\d{3})(\d{1,2})$/, "$1-$2");
    return digits;
  } else {
    // CNPJ: 00.000.000/0000-00
    digits = digits.slice(0, 14);
    digits = digits.replace(/^(\d{2})(\d)/, "$1.$2");
    digits = digits.replace(/^(\d{2})\.(\d{3})(\d)/, "$1.$2.$3");
    digits = digits.replace(/\.(\d{3})(\d)/, ".$1/$2");
    digits = digits.replace(/(\d{4})(\d{1,2})$/, "$1-$2");
    return digits;
  }
}

/**
 * Formats a date string into DD/MM/AAAA
 */
export function formatDateBRInput(value: string): string {
  if (!value) return "";
  let digits = value.replace(/\D/g, "").slice(0, 8);

  if (digits.length >= 5) {
    return digits.replace(/(\d{2})(\d{2})(\d{1,4})/, "$1/$2/$3");
  } else if (digits.length >= 3) {
    return digits.replace(/(\d{2})(\d{1,2})/, "$1/$2");
  }
  return digits;
}

/**
 * Formats a phone string into (00) 00000-0000 or (00) 0000-0000
 */
export function formatPhoneBR(value: string): string {
  if (!value) return "";
  let digits = value.replace(/\D/g, "").slice(0, 11);

  if (digits.length > 10) {
    // (00) 00000-0000
    return digits.replace(/(\d{2})(\d{5})(\d{4})/, "($1) $2-$3");
  } else if (digits.length > 6) {
    // (00) 0000-0000
    return digits.replace(/(\d{2})(\d{4})(\d{0,4})/, "($1) $2-$3");
  } else if (digits.length > 2) {
    return digits.replace(/(\d{2})(\d{0,5})/, "($1) $2");
  }
  return digits;
}

/**
 * Calculates net amount received after Asaas fees (R$ 1,99 PIX/boleto + R$ 0,99 envio de cobrança = R$ 2,98)
 */
export function calcNetAmountAfterAsaasFee(amount: number): number {
  if (!amount || isNaN(amount) || amount <= 0) return 0;
  return Math.round(Math.max(0, amount - ASAAS_TOTAL_TRANSACTION_FEE) * 100) / 100;
}

/**
 * Calculates EGN 10% commission on a single payment amount
 * 10% sobre o valor líquido recebido após abater as tarifas Asaas (R$ 1,99 PIX/boleto + R$ 0,99 envio = R$ 2,98)
 */
export function calcEgnCommissionSingle(amount: number): number {
  if (!amount || isNaN(amount) || amount <= 0) return 0;
  const net = Math.max(0, amount - ASAAS_TOTAL_TRANSACTION_FEE);
  return Math.round(net * 0.10 * 100) / 100;
}

/**
 * Calculates EGN 10% commission for setup fee with installments (10% líquido de cada parcela)
 */
export function calcEgnCommissionSetup(totalSetup: number, installments: number = 1) {
  const count = Math.max(1, installments || 1);
  if (!totalSetup || isNaN(totalSetup) || totalSetup <= 0) {
    return {
      installments: count,
      installmentAmount: 0,
      commissionPerInstallment: 0,
      totalCommission: 0,
    };
  }

  const instAmount = totalSetup / count;
  const commPerInst = calcEgnCommissionSingle(instAmount);
  const totalComm = Math.round(commPerInst * count * 100) / 100;

  return {
    installments: count,
    installmentAmount: instAmount,
    commissionPerInstallment: commPerInst,
    totalCommission: totalComm,
  };
}

/**
 * Compares two "MM/YYYY" monthReference strings chronologically (fixes year-rollover comparisons)
 */
export function compareMonthYear(a?: string, b?: string): number {
  const toIndex = (str?: string): number => {
    if (!str || !str.includes("/")) return 0;
    const [mStr, yStr] = str.split("/");
    const m = parseInt(mStr, 10);
    const y = parseInt(yStr, 10);
    if (isNaN(m) || isNaN(y)) return 0;
    return y * 12 + m;
  };
  return toIndex(a) - toIndex(b);
}

export interface CyclePreset {
  id: string;
  label: string;
  start: string; // YYYY-MM-DD
  end: string;   // YYYY-MM-DD
  isLatestClosed?: boolean;
  isCurrentOpen?: boolean;
  title?: string;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

const toIsoDate = (y: number, m0: number, d: number) => {
  const dt = new Date(y, m0, d);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
};

const MONTH_NAMES_PT = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

/**
 * Returns the last closed EGN commission cycle (25th prev month through 24th closing month).
 * On or after the 25th of month M, the last closed cycle ended on 24/M (start 25/(M-1), end 24/M).
 * Before the 25th of month M, the last closed cycle ended on 24/(M-1).
 */
export function getLastClosedCycle(now: Date = new Date()): CyclePreset {
  const day = now.getDate();
  const closingBase = day >= 25
    ? new Date(now.getFullYear(), now.getMonth(), 1)
    : new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const endYear = closingBase.getFullYear();
  const endMonth0 = closingBase.getMonth();
  const startBase = new Date(endYear, endMonth0 - 1, 1);
  const startYear = startBase.getFullYear();
  const startMonth0 = startBase.getMonth();

  const start = toIsoDate(startYear, startMonth0, 25);
  const end = toIsoDate(endYear, endMonth0, 24);
  return {
    id: `cycle_${start}_${end}`,
    label: `Ciclo 25/${pad2(startMonth0 + 1)} a 24/${pad2(endMonth0 + 1)}`,
    start,
    end,
    isLatestClosed: true,
    title: `Último ciclo fechado em 24/${pad2(endMonth0 + 1)}/${endYear} (repasse dia 25/${pad2(endMonth0 + 1)})`
  };
}

/**
 * Generates dynamic quick-filter cycle & calendar shortcuts based on current date.
 */
export function getDynamicCyclePresets(now: Date = new Date()): CyclePreset[] {
  const presets: CyclePreset[] = [];
  const day = now.getDate();

  // Reference closing month of the LAST CLOSED cycle
  const latestClosedBase = day >= 25
    ? new Date(now.getFullYear(), now.getMonth(), 1)
    : new Date(now.getFullYear(), now.getMonth() - 1, 1);

  // Add the 3 most recent closed cycles (chronological order)
  for (let offset = -2; offset <= 0; offset++) {
    const endDateRef = new Date(latestClosedBase.getFullYear(), latestClosedBase.getMonth() + offset, 1);
    const startDateRef = new Date(endDateRef.getFullYear(), endDateRef.getMonth() - 1, 1);
    const start = toIsoDate(startDateRef.getFullYear(), startDateRef.getMonth(), 25);
    const end = toIsoDate(endDateRef.getFullYear(), endDateRef.getMonth(), 24);
    const isLatestClosed = offset === 0;
    presets.push({
      id: `cycle_${start}_${end}`,
      label: `Ciclo 25/${pad2(startDateRef.getMonth() + 1)} a 24/${pad2(endDateRef.getMonth() + 1)}`,
      start,
      end,
      isLatestClosed,
      title: isLatestClosed
        ? `Último ciclo fechado até 24/${pad2(endDateRef.getMonth() + 1)}/${endDateRef.getFullYear()} (Repasse dia 25)`
        : `Ciclo fechado até 24/${pad2(endDateRef.getMonth() + 1)}/${endDateRef.getFullYear()}`
    });
  }

  // Add current open cycle (next closing on day 24)
  const nextCloseRef = new Date(latestClosedBase.getFullYear(), latestClosedBase.getMonth() + 1, 1);
  const openStartRef = new Date(nextCloseRef.getFullYear(), nextCloseRef.getMonth() - 1, 1);
  const openStart = toIsoDate(openStartRef.getFullYear(), openStartRef.getMonth(), 25);
  const openEnd = toIsoDate(nextCloseRef.getFullYear(), nextCloseRef.getMonth(), 24);
  presets.push({
    id: `cycle_open_${openStart}_${openEnd}`,
    label: `Atual 25/${pad2(openStartRef.getMonth() + 1)} a 24/${pad2(nextCloseRef.getMonth() + 1)}`,
    start: openStart,
    end: openEnd,
    isCurrentOpen: true,
    title: `Ciclo em andamento (fecha dia 24/${pad2(nextCloseRef.getMonth() + 1)}/${nextCloseRef.getFullYear()})`
  });

  // Add previous and current calendar months
  const prevCal = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevCalLastDay = new Date(prevCal.getFullYear(), prevCal.getMonth() + 1, 0).getDate();
  presets.push({
    id: `month_${prevCal.getFullYear()}_${prevCal.getMonth() + 1}`,
    label: `${MONTH_NAMES_PT[prevCal.getMonth()]}/${prevCal.getFullYear()}`,
    start: toIsoDate(prevCal.getFullYear(), prevCal.getMonth(), 1),
    end: toIsoDate(prevCal.getFullYear(), prevCal.getMonth(), prevCalLastDay)
  });

  const curCalLastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  presets.push({
    id: `month_${now.getFullYear()}_${now.getMonth() + 1}`,
    label: `${MONTH_NAMES_PT[now.getMonth()]}/${now.getFullYear()}`,
    start: toIsoDate(now.getFullYear(), now.getMonth(), 1),
    end: toIsoDate(now.getFullYear(), now.getMonth(), curCalLastDay)
  });

  // Current year
  presets.push({
    id: `year_${now.getFullYear()}`,
    label: `Ano ${now.getFullYear()}`,
    start: `${now.getFullYear()}-01-01`,
    end: `${now.getFullYear()}-12-31`
  });

  return presets;
}
