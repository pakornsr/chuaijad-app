import { Capacitor, registerPlugin } from "@capacitor/core";
import type { ResearchArticle } from "../types";
import type { StockFundamentals } from "./seedUniverse";

export interface NativeImapEmailResult {
  status: string;
  emails_scanned: number;
  skipped_already_synced?: number;
  partial_aborted?: boolean;
  max_email_epoch_ms?: number;
  new_message_ids?: string[];
  matched_subjects: string[];
  extracted_texts: {
    filename: string;
    text: string;
    is_pdf?: boolean;
    received_date?: string;
    email_id?: string;
  }[];
  warnings: string[];
}

export interface DimeNativePluginInterface {
  fetchUsdThb(): Promise<{ rate: number; source: string }>;
  fetchYahooFundamentals(options: {
    tickers: string[];
  }): Promise<{ items: Record<string, Partial<StockFundamentals>> }>;
  fetchMonthlyHistory(options: {
    tickers: string[];
    years: number;
  }): Promise<{ series: Record<string, [string, number][]> }>;
  fetchRssNews(options: {
    ticker: string;
    companyName: string;
  }): Promise<{ articles: ResearchArticle[] }>;
  extractPdfText(options: {
    base64: string;
    password?: string;
  }): Promise<{ ok: boolean; text: string; error?: string }>;
  extractEmlText(options: {
    base64: string;
    pdfPassword?: string;
  }): Promise<{ ok: boolean; texts: { filename: string; text: string }[]; warnings: string[] }>;
  syncImapEmails(options: {
    email: string;
    appPassword: string;
    imapHost: string;
    imapPort?: number;
    pdfPassword?: string;
    lookbackDays: number;
    knownMessageIds?: string[];
    sinceEpochMs?: number;
  }): Promise<NativeImapEmailResult>;
  openExternalUrl(options: { url: string }): Promise<{ ok: boolean }>;
}

const DimeNative = registerPlugin<DimeNativePluginInterface>("DimeNative");

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform();
}

export async function nativeFetchUsdThb(): Promise<{ rate: number; source: string } | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await DimeNative.fetchUsdThb();
    if (res && Number.isFinite(res.rate) && res.rate > 20 && res.rate < 60) {
      return res;
    }
  } catch {
    // fallback gracefully
  }
  return null;
}

export async function nativeFetchYahooFundamentals(
  tickers: string[]
): Promise<Record<string, Partial<StockFundamentals>>> {
  if (!isNativeAndroid() || tickers.length === 0) return {};
  try {
    const res = await DimeNative.fetchYahooFundamentals({ tickers });
    return res?.items || {};
  } catch {
    return {};
  }
}

export async function nativeFetchMonthlyHistory(
  tickers: string[],
  years: number
): Promise<Record<string, [string, number][]>> {
  if (!isNativeAndroid() || tickers.length === 0) return {};
  try {
    const res = await DimeNative.fetchMonthlyHistory({ tickers, years });
    return res?.series || {};
  } catch {
    return {};
  }
}

export async function nativeFetchRssNews(
  ticker: string,
  companyName: string
): Promise<ResearchArticle[]> {
  if (!isNativeAndroid()) return [];
  try {
    const res = await DimeNative.fetchRssNews({ ticker, companyName });
    return Array.isArray(res?.articles) ? res.articles : [];
  } catch {
    return [];
  }
}

export async function nativeExtractPdfText(
  base64: string,
  password = ""
): Promise<{ ok: boolean; text: string; error?: string }> {
  if (!isNativeAndroid()) {
    return { ok: false, text: "", error: "PDF decryption requires Android native engine" };
  }
  try {
    return await DimeNative.extractPdfText({ base64, password });
  } catch (e) {
    return {
      ok: false,
      text: "",
      error: e instanceof Error ? e.message : "อ่านไฟล์ PDF ไม่สำเร็จ",
    };
  }
}

export async function nativeExtractEmlText(
  base64: string,
  pdfPassword = ""
): Promise<{ ok: boolean; texts: { filename: string; text: string }[]; warnings: string[] }> {
  if (!isNativeAndroid()) {
    return { ok: false, texts: [], warnings: ["EML parsing requires Android native engine"] };
  }
  try {
    return await DimeNative.extractEmlText({ base64, pdfPassword });
  } catch (e) {
    return {
      ok: false,
      texts: [],
      warnings: [e instanceof Error ? e.message : "อ่านไฟล์ EML ไม่สำเร็จ"],
    };
  }
}

export async function nativeSyncImapEmails(options: {
  email: string;
  appPassword: string;
  imapHost: string;
  imapPort?: number;
  pdfPassword?: string;
  lookbackDays: number;
  knownMessageIds?: string[];
  sinceEpochMs?: number;
}): Promise<NativeImapEmailResult> {
  if (!isNativeAndroid()) {
    return {
      status: "unavailable",
      emails_scanned: 0,
      matched_subjects: [],
      extracted_texts: [],
      warnings: ["IMAP native sync ใช้ได้บนแอพ Android"],
    };
  }
  return DimeNative.syncImapEmails(options);
}

export async function nativeOpenExternalUrl(url: string): Promise<void> {
  if (isNativeAndroid()) {
    try {
      await DimeNative.openExternalUrl({ url });
      return;
    } catch {
      // fallback
    }
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
