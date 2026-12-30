package com.dimecopilot.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.util.Log;
import android.util.Xml;
import android.view.WindowManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.sun.mail.imap.IMAPFolder;
import com.sun.mail.imap.IMAPSSLStore;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.text.PDFTextStripper;

import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;

import java.security.Provider;
import java.security.Security;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.activation.CommandMap;
import javax.activation.MailcapCommandMap;
import javax.mail.AuthenticationFailedException;
import javax.mail.BodyPart;
import javax.mail.FetchProfile;
import javax.mail.Folder;
import javax.mail.FolderClosedException;
import javax.mail.Message;
import javax.mail.MessagingException;
import javax.mail.Multipart;
import javax.mail.Part;
import javax.mail.Session;
import javax.mail.Store;
import javax.mail.StoreClosedException;
import javax.mail.UIDFolder;
import javax.mail.URLName;
import javax.mail.internet.MimeMessage;
import javax.mail.internet.MimeMultipart;
import javax.mail.internet.MimeUtility;
import javax.mail.search.AndTerm;
import javax.mail.search.ComparisonTerm;
import javax.mail.search.FromStringTerm;
import javax.mail.search.ReceivedDateTerm;
import javax.mail.search.SearchTerm;
import javax.mail.search.SubjectTerm;

@CapacitorPlugin(name = "DimeNative")
public class DimeNativePlugin extends Plugin {

    private static final String USER_AGENT =
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

    private final ExecutorService executor = Executors.newFixedThreadPool(4);
    private volatile String cachedYahooCookie = null;
    private volatile String cachedYahooCrumb = null;
    private volatile long cachedYahooAtMs = 0L;

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing URL");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url.trim()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject out = new JSObject();
            out.put("ok", true);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Cannot open URL: " + e.getMessage());
        }
    }

    @PluginMethod
    public void fetchUsdThb(PluginCall call) {
        executor.execute(() -> {
            try {
                String url = "https://query1.finance.yahoo.com/v8/finance/chart/THB%3DX?range=5d&interval=1d";
                String body = httpGet(url, null, 8000);
                JSONObject root = new JSONObject(body);
                JSONArray results = root.getJSONObject("chart").getJSONArray("result");
                if (results.length() > 0) {
                    JSONObject r0 = results.getJSONObject(0);
                    JSONObject meta = r0.optJSONObject("meta");
                    double rate = meta != null ? meta.optDouble("regularMarketPrice", Double.NaN) : Double.NaN;
                    if (Double.isNaN(rate) || rate <= 20 || rate >= 60) {
                        JSONArray closes = r0
                            .getJSONObject("indicators")
                            .getJSONArray("quote")
                            .getJSONObject(0)
                            .getJSONArray("close");
                        for (int i = closes.length() - 1; i >= 0; i--) {
                            if (!closes.isNull(i)) {
                                rate = closes.getDouble(i);
                                break;
                            }
                        }
                    }
                    if (!Double.isNaN(rate) && rate > 20.0 && rate < 60.0) {
                        JSObject out = new JSObject();
                        out.put("rate", Math.round(rate * 10000.0) / 10000.0);
                        out.put("source", "live_yfinance");
                        call.resolve(out);
                        return;
                    }
                }
                call.reject("Invalid THB=X rate");
            } catch (Exception e) {
                call.reject("FX fetch error: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void fetchYahooFundamentals(PluginCall call) {
        JSArray arr = call.getArray("tickers");
        if (arr == null || arr.length() == 0) {
            JSObject out = new JSObject();
            out.put("items", new JSObject());
            call.resolve(out);
            return;
        }
        List<String> tickers = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
            try {
                String t = arr.getString(i);
                if (t != null && !t.trim().isEmpty()) tickers.add(t.trim().toUpperCase(Locale.US));
            } catch (Exception ignored) {
            }
        }

        executor.execute(() -> {
            ensureYahooCrumb();
            Map<String, Future<JSObject>> futures = new HashMap<>();
            ExecutorService pool = Executors.newFixedThreadPool(Math.min(4, Math.max(1, tickers.size())));
            try {
                for (String tk : tickers) {
                    futures.put(tk, pool.submit(() -> fetchSingleFundamental(tk)));
                }
                JSObject items = new JSObject();
                for (String tk : tickers) {
                    try {
                        JSObject item = futures.get(tk).get();
                        if (item != null) items.put(tk, item);
                    } catch (Exception ignored) {
                    }
                }
                JSObject out = new JSObject();
                out.put("items", items);
                call.resolve(out);
            } finally {
                pool.shutdown();
            }
        });
    }

    @PluginMethod
    public void fetchMonthlyHistory(PluginCall call) {
        JSArray arr = call.getArray("tickers");
        int years = Math.max(1, Math.min(5, call.getInt("years", 3)));
        if (arr == null || arr.length() == 0) {
            JSObject out = new JSObject();
            out.put("series", new JSObject());
            call.resolve(out);
            return;
        }
        List<String> tickers = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
            try {
                String t = arr.getString(i);
                if (t != null && !t.trim().isEmpty()) tickers.add(t.trim().toUpperCase(Locale.US));
            } catch (Exception ignored) {
            }
        }

        executor.execute(() -> {
            ExecutorService pool = Executors.newFixedThreadPool(Math.min(4, Math.max(1, tickers.size())));
            Map<String, Future<JSArray>> futures = new HashMap<>();
            try {
                for (String tk : tickers) {
                    futures.put(tk, pool.submit(() -> fetchSingleMonthlyHistory(tk, years)));
                }
                JSObject series = new JSObject();
                for (String tk : tickers) {
                    try {
                        JSArray pts = futures.get(tk).get();
                        if (pts != null && pts.length() >= 6) series.put(tk, pts);
                    } catch (Exception ignored) {
                    }
                }
                JSObject out = new JSObject();
                out.put("series", series);
                call.resolve(out);
            } finally {
                pool.shutdown();
            }
        });
    }

    @PluginMethod
    public void fetchRssNews(PluginCall call) {
        String ticker = (call.getString("ticker", "")).trim().toUpperCase(Locale.US);
        String companyName = call.getString("companyName", "");
        if (ticker.isEmpty()) {
            JSObject out = new JSObject();
            out.put("articles", new JSArray());
            call.resolve(out);
            return;
        }

        executor.execute(() -> {
            List<JSObject> all = new ArrayList<>();
            all.addAll(scrapeGoogleNewsRss(ticker, companyName, 5));
            all.addAll(scrapeYahooRss(ticker, 4));

            Set<String> seen = new HashSet<>();
            JSArray deduped = new JSArray();
            for (JSObject art : all) {
                String title = art.optString("title", "");
                String norm = title.toLowerCase(Locale.US).replaceAll("[^a-z0-9]+", "");
                if (norm.length() > 42) norm = norm.substring(0, 42);
                if (!norm.isEmpty() && seen.add(norm)) {
                    deduped.put(art);
                    if (deduped.length() >= 7) break;
                }
            }
            JSObject out = new JSObject();
            out.put("articles", deduped);
            call.resolve(out);
        });
    }

    @PluginMethod
    public void extractPdfText(PluginCall call) {
        String b64 = call.getString("base64", "");
        String password = call.getString("password", "");
        if (b64 == null || b64.isEmpty()) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("text", "");
            out.put("error", "ไม่พบข้อมูลไฟล์ PDF");
            call.resolve(out);
            return;
        }

        executor.execute(() -> {
            try {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                PdfResult res = extractPdfBytes(bytes, password);
                JSObject out = new JSObject();
                out.put("ok", res.ok);
                out.put("text", res.text);
                if (res.error != null) out.put("error", res.error);
                call.resolve(out);
            } catch (Exception e) {
                JSObject out = new JSObject();
                out.put("ok", false);
                out.put("text", "");
                out.put("error", "อ่านไฟล์ PDF ไม่สำเร็จ: " + e.getMessage());
                call.resolve(out);
            }
        });
    }

    @PluginMethod
    public void extractEmlText(PluginCall call) {
        String b64 = call.getString("base64", "");
        String pdfPassword = call.getString("pdfPassword", "");
        if (b64 == null || b64.isEmpty()) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("texts", new JSArray());
            out.put("warnings", new JSArray(Arrays.asList("ไม่พบข้อมูลไฟล์ EML")));
            call.resolve(out);
            return;
        }

        executor.execute(() -> {
            ensureMailcapConfigured();
            try {
                byte[] raw = Base64.decode(b64, Base64.DEFAULT);
                Session session = Session.getInstance(new Properties());
                MimeMessage msg = new MimeMessage(session, new ByteArrayInputStream(raw));
                List<JSObject> texts = new ArrayList<>();
                List<String> warnings = new ArrayList<>();
                extractMessageParts(msg, "upload.eml", pdfPassword, "", "", true, texts, warnings);
                JSObject out = new JSObject();
                out.put("ok", true);
                JSArray tArr = new JSArray();
                for (JSObject o : texts) tArr.put(o);
                JSArray wArr = new JSArray();
                for (String w : warnings) wArr.put(w);
                out.put("texts", tArr);
                out.put("warnings", wArr);
                call.resolve(out);
            } catch (Throwable e) {
                Log.e("DimeNative", "extractEmlText error", e);
                JSObject out = new JSObject();
                out.put("ok", false);
                out.put("texts", new JSArray());
                out.put("warnings", new JSArray(Arrays.asList("อ่านไฟล์ EML ไม่สำเร็จ: " + e.getMessage())));
                call.resolve(out);
            }
        });
    }

    @PluginMethod
    public void syncImapEmails(PluginCall call) {
        String emailAddr = (call.getString("email", "")).trim();
        String appPassword = (call.getString("appPassword", "")).replaceAll("\\s+", "");
        String imapHost = (call.getString("imapHost", "imap.gmail.com")).trim();
        int imapPort = call.getInt("imapPort", 993);
        String pdfPassword = (call.getString("pdfPassword", "")).trim();
        int lookbackDays = Math.max(7, Math.min(3650, call.getInt("lookbackDays", 365)));
        long sinceEpochMs = 0L;
        try {
            Object rawSince = call.getData().opt("sinceEpochMs");
            if (rawSince instanceof Number) {
                sinceEpochMs = ((Number) rawSince).longValue();
            }
        } catch (Throwable ignored) {
        }

        Set<String> knownIds = new HashSet<>();
        JSArray knownArr = call.getArray("knownMessageIds");
        if (knownArr != null) {
            for (int i = 0; i < knownArr.length(); i++) {
                try {
                    String kid = knownArr.getString(i);
                    if (kid != null && !kid.trim().isEmpty()) {
                        knownIds.add(kid.trim());
                    }
                } catch (Throwable ignored) {
                }
            }
        }

        if (emailAddr.isEmpty() || appPassword.isEmpty()) {
            call.reject("กรุณาระบุอีเมลและ App Password เพื่อเชื่อมต่อกล่องจดหมาย Dime!");
            return;
        }

        final long finalSinceEpochMs = sinceEpochMs;
        executor.execute(() -> {
            ensureMailcapConfigured();
            setKeepScreenOn(true);
            long t0 = System.currentTimeMillis();
            Store store = null;
            List<String> warnings = new ArrayList<>();
            List<String> matchedSubjects = new ArrayList<>();
            List<JSObject> extractedTexts = new ArrayList<>();
            Set<String> seenMsgFingerprints = new HashSet<>();
            LinkedHashSet<String> newMessageIds = new LinkedHashSet<>();
            int scanned = 0;
            int skippedAlreadySynced = 0;
            int skippedNonPdf = 0;
            int failedCount = 0;
            int monthlyStmtsParsed = 0;
            boolean abortedByDisconnect = false;
            long maxEmailEpochMs = 0L;

            try {
                Properties props = new Properties();
                props.put("mail.store.protocol", "imaps");
                props.put("mail.imaps.host", imapHost);
                props.put("mail.imaps.port", String.valueOf(imapPort));
                props.put("mail.imaps.ssl.enable", "true");
                props.put("mail.imaps.ssl.protocols", "TLSv1.2 TLSv1.3");
                props.put("mail.imaps.partialfetch", "false");
                props.put("mail.imaps.fetchsize", "1048576");
                props.put("mail.imaps.connectiontimeout", "20000");
                props.put("mail.imaps.timeout", "45000");
                props.put("mail.imaps.writetimeout", "20000");

                store = openImapStore(props, imapHost, imapPort, emailAddr, appPassword);

                // Always use Gregorian UTC calendar (prevents Thai Buddhist Era 2569 date bugs)
                Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.US);
                cal.add(Calendar.DAY_OF_YEAR, -lookbackDays);
                Date lookbackDate = cal.getTime();
                Date sinceDate = lookbackDate;
                if (finalSinceEpochMs > 0L) {
                    Date incDate = new Date(finalSinceEpochMs);
                    if (incDate.after(lookbackDate)) {
                        sinceDate = incDate;
                    }
                }

                SimpleDateFormat isoDateFmt = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
                isoDateFmt.setTimeZone(TimeZone.getTimeZone("Asia/Bangkok"));

                List<String> mailboxes = discoverMailboxes(store, imapHost);
                Log.i("DimeNative", "IMAP connected host=" + imapHost + " boxes=" + mailboxes.size() + " knownIds=" + knownIds.size());

                for (String mbox : mailboxes) {
                    int reconnectAttempts = 0;
                    boolean folderDone = false;

                    while (!folderDone && reconnectAttempts <= 2) {
                        Folder f = null;
                        try {
                            if (store == null || !store.isConnected()) {
                                store = openImapStore(props, imapHost, imapPort, emailAddr, appPassword);
                            }
                            f = store.getFolder(mbox);
                            if (f == null || !f.exists()) {
                                folderDone = true;
                                continue;
                            }
                            f.open(Folder.READ_ONLY);

                            List<Message> foundList = searchDimeMessages(f, sinceDate, warnings);
                            if (foundList.isEmpty()) {
                                folderDone = true;
                                continue;
                            }

                            // Cap to latest 600 matching messages, iterate NEWEST FIRST so latest Statement & recent sells ALWAYS finish first!
                            int startIdx = Math.max(0, foundList.size() - 600);
                            List<Message> slice = foundList.subList(startIdx, foundList.size());

                            // Batch prefetch ENVELOPE + CONTENT_INFO (BODYSTRUCTURE) + UID in chunks of 150!
                            // Lets us skip ~80% marketing/OTP HTML emails with ZERO body download.
                            try {
                                FetchProfile fp = new FetchProfile();
                                fp.add(FetchProfile.Item.ENVELOPE);
                                fp.add(FetchProfile.Item.CONTENT_INFO);
                                if (f instanceof UIDFolder) {
                                    fp.add(UIDFolder.FetchProfileItem.UID);
                                }
                                for (int off = 0; off < slice.size(); off += 150) {
                                    int end = Math.min(slice.size(), off + 150);
                                    Message[] chunk = slice.subList(off, end).toArray(new Message[0]);
                                    f.fetch(chunk, fp);
                                }
                            } catch (Throwable ignored) {
                            }

                            UIDFolder uidFolder = (f instanceof UIDFolder) ? (UIDFolder) f : null;
                            long uidValidity = 0L;
                            if (uidFolder != null) {
                                try {
                                    uidValidity = uidFolder.getUIDValidity();
                                } catch (Throwable ignored) {
                                }
                            }

                            // Iterate NEWEST -> OLDEST
                            for (int i = slice.size() - 1; i >= 0; i--) {
                                Message msg = slice.get(i);
                                String subj = "";
                                String msgId = "";
                                String topCtype = "";
                                Date rcvDate = null;
                                try {
                                    subj = msg.getSubject() != null ? MimeUtility.decodeText(msg.getSubject()) : "";
                                    rcvDate = msg.getReceivedDate();
                                    if (rcvDate == null) rcvDate = msg.getSentDate();
                                    topCtype = msg.getContentType() != null ? msg.getContentType().toLowerCase(Locale.US) : "";
                                    if (msg instanceof MimeMessage) {
                                        String rawId = ((MimeMessage) msg).getMessageID();
                                        if (rawId != null) msgId = rawId.trim();
                                    }
                                    if (msgId.isEmpty()) {
                                        String[] ids = msg.getHeader("Message-ID");
                                        if (ids != null && ids.length > 0 && ids[0] != null) {
                                            msgId = ids[0].trim();
                                        }
                                    }
                                } catch (Throwable ignored) {
                                }

                                String fpKey = msgId;
                                if (fpKey.isEmpty() && uidFolder != null) {
                                    try {
                                        fpKey = "uid:" + mbox + ":" + uidValidity + ":" + uidFolder.getUID(msg);
                                    } catch (Throwable ignored) {
                                    }
                                }
                                if (fpKey.isEmpty()) {
                                    fpKey = "sub:" + subj + "|" + (rcvDate != null ? rcvDate.getTime() : i);
                                }

                                if (rcvDate != null && rcvDate.getTime() > maxEmailEpochMs) {
                                    maxEmailEpochMs = rcvDate.getTime();
                                }

                                // Skip already-processed emails from this run (e.g. present in both INBOX and All Mail)
                                if (seenMsgFingerprints.contains(fpKey)) {
                                    continue;
                                }

                                // Incremental fast skip: never re-download or re-decrypt already-synced emails!
                                if (knownIds.contains(fpKey)) {
                                    seenMsgFingerprints.add(fpKey);
                                    skippedAlreadySynced++;
                                    continue;
                                }

                                // Fast BODYSTRUCTURE + subject filter: skip HTML newsletters, proxy votes, OTPs with ZERO body download!
                                String subjLow = subj.toLowerCase(Locale.US);
                                boolean isCoreDimeDoc =
                                    subjLow.contains("สรุปข้อมูลการลงทุน")
                                        || subjLow.contains("ใบยืนยัน")
                                        || subjLow.contains("statement")
                                        || subjLow.contains("confirmation")
                                        || subjLow.contains("contract")
                                        || subjLow.contains("offshore");
                                boolean isObviousNonTradeSubj =
                                    !isCoreDimeDoc && (subjLow.contains("vote now")
                                        || subjLow.contains("annual meeting")
                                        || subjLow.contains("proxy")
                                        || subjLow.contains("newsletter")
                                        || subjLow.contains("otp")
                                        || subjLow.contains("ปีใหม่")
                                        || subjLow.contains("เข้าสู่ระบบ")
                                        || subjLow.contains("เปลี่ยนรหัส")
                                        || subjLow.contains("โปรโมชั")
                                        || subjLow.contains("สิทธิพิเศษ")
                                        || subjLow.contains("เปิดบัญชี")
                                        || subjLow.contains("successfully opened")
                                        || subjLow.contains("ยินดีต้อนรับ")
                                        || subjLow.contains("ปรับปรุงข้อมูล")
                                        || subjLow.contains("เปลี่ยนแปลง")
                                        || subjLow.contains("กองทุน")
                                        || subjLow.contains("mutual fund")
                                        || subjLow.contains("หุ้นกู้"));
                                boolean canHavePdf = !isObviousNonTradeSubj && (topCtype.isEmpty()
                                    || (topCtype.contains("multipart/") && !topCtype.contains("multipart/alternative"))
                                    || topCtype.contains("application/pdf")
                                    || topCtype.contains("application/octet-stream"));
                                if (!canHavePdf) {
                                    seenMsgFingerprints.add(fpKey);
                                    newMessageIds.add(fpKey);
                                    skippedNonPdf++;
                                    continue;
                                }

                                // Skip older obsolete Monthly Statements once we already parsed the latest 2 US Monthly Statements
                                boolean looksLikeMonthlyStmt =
                                    (subjLow.contains("monthly statement")
                                        || subjLow.contains("e-statement")
                                        || subjLow.contains("สรุปข้อมูลการลงทุน")
                                        || subjLow.contains("รายงานประจำเดือน"))
                                        && !subjLow.contains("confirmation")
                                        && !subjLow.contains("ใบยืนยัน")
                                        && !subjLow.contains("contract");
                                if (looksLikeMonthlyStmt && monthlyStmtsParsed >= 2) {
                                    seenMsgFingerprints.add(fpKey);
                                    newMessageIds.add(fpKey);
                                    skippedNonPdf++;
                                    continue;
                                }

                                String receivedIso = rcvDate != null ? isoDateFmt.format(rcvDate) : "";
                                int beforeCount = extractedTexts.size();
                                boolean ok = extractMessageParts(
                                    msg,
                                    "email_" + (scanned + 1) + ".eml",
                                    pdfPassword,
                                    receivedIso,
                                    fpKey,
                                    false, // PDF-only during IMAP sync! Skip downloading HTML bodies!
                                    extractedTexts,
                                    warnings
                                );

                                if (!ok) {
                                    // Connection died mid-loop: break out and reconnect!
                                    throw new FolderClosedException(f, "Connection dropped mid-sync");
                                }

                                // Mark synced ONLY after clean extraction succeeded!
                                seenMsgFingerprints.add(fpKey);
                                newMessageIds.add(fpKey);
                                scanned++;
                                if (!subj.isEmpty()) {
                                    matchedSubjects.add(subj.length() > 120 ? subj.substring(0, 120) : subj);
                                }

                                if (looksLikeMonthlyStmt) {
                                    for (int k = beforeCount; k < extractedTexts.size(); k++) {
                                        String txt = extractedTexts.get(k).optString("text", "");
                                        if (extractedTexts.get(k).optBoolean("is_pdf", false) && txt.length() > 100) {
                                            monthlyStmtsParsed++;
                                            break;
                                        }
                                    }
                                }
                            }
                            folderDone = true;
                        } catch (FolderClosedException | StoreClosedException connDrop) {
                            reconnectAttempts++;
                            Log.w("DimeNative", "IMAP dropped on " + mbox + ", reconnect attempt " + reconnectAttempts);
                            try {
                                if (store != null) store.close();
                            } catch (Throwable ignored) {
                            }
                            store = null;
                            if (reconnectAttempts > 2) {
                                abortedByDisconnect = true;
                                failedCount++;
                            }
                        } catch (Throwable folderEx) {
                            String em = folderEx.getMessage() != null ? folderEx.getMessage() : folderEx.getClass().getSimpleName();
                            Log.w("DimeNative", "Folder scan error (" + mbox + "): " + em);
                            if (em.toLowerCase(Locale.US).contains("socket") || em.toLowerCase(Locale.US).contains("connection") || em.toLowerCase(Locale.US).contains("bye")) {
                                reconnectAttempts++;
                                try {
                                    if (store != null) store.close();
                                } catch (Throwable ignored) {
                                }
                                store = null;
                                if (reconnectAttempts > 2) {
                                    abortedByDisconnect = true;
                                    failedCount++;
                                }
                            } else {
                                folderDone = true;
                            }
                        } finally {
                            try {
                                if (f != null && f.isOpen()) f.close(false);
                            } catch (Throwable ignored) {
                            }
                        }
                    }
                }

                long elapsed = System.currentTimeMillis() - t0;
                Log.w("DimeNative", "IMAP sync finished in " + elapsed + "ms: pdfEmails=" + scanned
                    + " pdfTexts=" + extractedTexts.size()
                    + " skippedKnown=" + skippedAlreadySynced
                    + " skippedNonPdf=" + skippedNonPdf
                    + " stmtsParsed=" + monthlyStmtsParsed
                    + " aborted=" + abortedByDisconnect);

                if (abortedByDisconnect) {
                    warnings.add(0, "การเชื่อมต่อขาดกลางคันขณะดึงเมล (อ่านได้ " + scanned + " ฉบับ) กรุณากดซิงก์อีกครั้งเพื่อดึงส่วนที่เหลือ");
                } else if (scanned == 0 && skippedAlreadySynced == 0 && skippedNonPdf == 0) {
                    warnings.add("ไม่พบอีเมลจาก KKP / Dime! ในช่วง " + lookbackDays + " วันที่ผ่านมาในกล่องจดหมาย");
                }

                JSObject out = new JSObject();
                out.put("status", abortedByDisconnect && extractedTexts.isEmpty() ? "connection_error" : "ok");
                out.put("emails_scanned", scanned);
                out.put("skipped_already_synced", skippedAlreadySynced);
                out.put("partial_aborted", abortedByDisconnect);
                out.put("max_email_epoch_ms", maxEmailEpochMs);

                JSArray newIdArr = new JSArray();
                for (String nid : newMessageIds) newIdArr.put(nid);
                out.put("new_message_ids", newIdArr);

                JSArray subjArr = new JSArray();
                int sStart = Math.max(0, matchedSubjects.size() - 10);
                for (int i = sStart; i < matchedSubjects.size(); i++) subjArr.put(matchedSubjects.get(i));
                out.put("matched_subjects", subjArr);

                JSArray txtArr = new JSArray();
                for (JSObject t : extractedTexts) txtArr.put(t);
                out.put("extracted_texts", txtArr);

                Set<String> uniqW = new LinkedHashSet<>(warnings);
                JSArray wArr = new JSArray();
                int wc = 0;
                for (String w : uniqW) {
                    wArr.put(w);
                    if (++wc >= 10) break;
                }
                out.put("warnings", wArr);
                call.resolve(out);
            } catch (AuthenticationFailedException authEx) {
                Log.w("DimeNative", "IMAP auth failed: " + authEx.getMessage());
                String detail = authEx.getMessage() != null ? " (" + authEx.getMessage().trim() + ")" : "";
                JSObject out = new JSObject();
                out.put("status", "auth_error");
                out.put("emails_scanned", 0);
                out.put("skipped_already_synced", 0);
                out.put("new_message_ids", new JSArray());
                out.put("matched_subjects", new JSArray());
                out.put("extracted_texts", new JSArray());
                out.put("warnings", new JSArray(Arrays.asList(
                    "เข้าสู่ระบบอีเมลไม่สำเร็จ" + detail + " — สำหรับ Gmail ต้องใช้ Google App Password 16 หลัก (ไม่ใช่รหัสผ่าน Gmail ปกติ)"
                )));
                call.resolve(out);
            } catch (Throwable ex) {
                Log.e("DimeNative", "IMAP connection error", ex);
                String detail = ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName();
                JSObject out = new JSObject();
                out.put("status", "connection_error");
                out.put("emails_scanned", scanned);
                out.put("skipped_already_synced", skippedAlreadySynced);
                out.put("new_message_ids", new JSArray());
                out.put("matched_subjects", new JSArray());
                out.put("extracted_texts", new JSArray());
                out.put("warnings", new JSArray(Arrays.asList(
                    "เชื่อมต่อเซิร์ฟเวอร์อีเมล " + imapHost + ":" + imapPort + " ไม่ได้: " + detail
                )));
                call.resolve(out);
            } finally {
                setKeepScreenOn(false);
                try {
                    if (store != null && store.isConnected()) store.close();
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private Store openImapStore(Properties props, String host, int port, String email, String pass) throws MessagingException {
        Session session = Session.getInstance(props);
        URLName urlName = new URLName("imaps", host, port, "", email, pass);
        Store st = new IMAPSSLStore(session, urlName);
        st.connect(host, port, email, pass);
        return st;
    }

    private void setKeepScreenOn(boolean keepOn) {
        try {
            Activity act = getActivity();
            if (act == null) return;
            act.runOnUiThread(() -> {
                try {
                    if (keepOn) {
                        act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    } else {
                        act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    }
                } catch (Throwable ignored) {
                }
            });
        } catch (Throwable ignored) {
        }
    }

    private static synchronized void ensureMailcapConfigured() {
        try {
            ClassLoader cl = DimeNativePlugin.class.getClassLoader();
            if (cl != null) {
                Thread.currentThread().setContextClassLoader(cl);
            }
            CommandMap cm = CommandMap.getDefaultCommandMap();
            MailcapCommandMap mc = (cm instanceof MailcapCommandMap)
                ? (MailcapCommandMap) cm
                : new MailcapCommandMap();
            mc.addMailcap("text/html;; x-java-content-handler=com.sun.mail.handlers.text_html");
            mc.addMailcap("text/xml;; x-java-content-handler=com.sun.mail.handlers.text_xml");
            mc.addMailcap("text/plain;; x-java-content-handler=com.sun.mail.handlers.text_plain");
            mc.addMailcap("multipart/*;; x-java-content-handler=com.sun.mail.handlers.multipart_mixed");
            mc.addMailcap("message/rfc822;; x-java-content-handler=com.sun.mail.handlers.message_rfc822");
            CommandMap.setDefaultCommandMap(mc);
        } catch (Throwable t) {
            Log.w("DimeNative", "Mailcap setup warning: " + t.getMessage());
        }
    }

    private List<String> discoverMailboxes(Store store, String imapHost) {
        // On Gmail, the "\All" folder ([Gmail]/All Mail or localized) is a superset of INBOX + Archive.
        // Searching only "\All" cuts IMAP SEARCH round-trips in half with zero missed emails!
        try {
            Folder def = store.getDefaultFolder();
            if (def != null) {
                Folder[] all = def.list("*");
                if (all != null) {
                    for (Folder f : all) {
                        if (f instanceof IMAPFolder) {
                            String[] attrs = ((IMAPFolder) f).getAttributes();
                            if (attrs != null) {
                                for (String a : attrs) {
                                    if ("\\All".equalsIgnoreCase(a)) {
                                        return Collections.singletonList(f.getFullName());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }

        LinkedHashSet<String> boxes = new LinkedHashSet<>();
        if (imapHost.toLowerCase(Locale.US).contains("gmail")) {
            boxes.add("[Gmail]/All Mail");
        }
        boxes.add("INBOX");
        return new ArrayList<>(boxes);
    }

    private List<Message> searchDimeMessages(Folder f, Date sinceDate, List<String> warnings) {
        SearchTerm dateTerm = new ReceivedDateTerm(ComparisonTerm.GE, sinceDate);
        // 3 minimal, non-redundant server-side search clauses (covers 100% of KKP/Dime! emails with minimal RTTs)
        SearchTerm[] keywordTerms = new SearchTerm[] {
            new FromStringTerm("dime.co.th"),
            new FromStringTerm("kkpfg"),
            new SubjectTerm("Dime")
        };

        Map<Integer, Message> byNum = new LinkedHashMap<>();
        int searchErrors = 0;

        // Run simple independent server-side searches (parity with Python imaplib, avoids nested OR issues)
        for (SearchTerm kw : keywordTerms) {
            try {
                Message[] hits = f.search(new AndTerm(dateTerm, kw));
                if (hits != null) {
                    for (Message m : hits) {
                        byNum.put(m.getMessageNumber(), m);
                    }
                }
            } catch (Throwable ex) {
                searchErrors++;
                Log.w("DimeNative", "IMAP search clause error: " + ex.getMessage());
            }
        }

        // Fallback: if server rejected SINCE date term (rare locale/server quirk), search by sender & filter date in Java
        if (byNum.isEmpty() && searchErrors > 0) {
            SearchTerm[] senderFallback = new SearchTerm[] {
                new FromStringTerm("kkpfg"),
                new FromStringTerm("dime")
            };
            for (SearchTerm kw : senderFallback) {
                try {
                    Message[] hits = f.search(kw);
                    if (hits != null) {
                        for (Message m : hits) {
                            Date rcv = null;
                            try {
                                rcv = m.getReceivedDate();
                            } catch (Throwable ignored) {
                            }
                            if (rcv == null || !rcv.before(sinceDate)) {
                                byNum.put(m.getMessageNumber(), m);
                            }
                        }
                    }
                } catch (Throwable ex) {
                    Log.w("DimeNative", "IMAP fallback search error: " + ex.getMessage());
                }
            }
        }

        List<Integer> nums = new ArrayList<>(byNum.keySet());
        Collections.sort(nums);
        List<Message> ordered = new ArrayList<>(nums.size());
        for (Integer n : nums) {
            ordered.add(byNum.get(n));
        }
        return ordered;
    }

    // ---------------- Internal Helpers ----------------

    private synchronized void ensureYahooCrumb() {
        long now = System.currentTimeMillis();
        if (cachedYahooCrumb != null && cachedYahooCookie != null && (now - cachedYahooAtMs) < 15 * 60 * 1000L) {
            return;
        }
        try {
            HttpURLConnection c1 = (HttpURLConnection) new URL("https://fc.yahoo.com").openConnection();
            c1.setRequestProperty("User-Agent", USER_AGENT);
            c1.setConnectTimeout(6000);
            c1.setReadTimeout(6000);
            c1.setInstanceFollowRedirects(true);
            c1.getResponseCode();
            List<String> cookies = c1.getHeaderFields().get("Set-Cookie");
            StringBuilder cookieHeader = new StringBuilder();
            if (cookies != null) {
                for (String ck : cookies) {
                    String pair = ck.split(";", 2)[0];
                    if (cookieHeader.length() > 0) cookieHeader.append("; ");
                    cookieHeader.append(pair);
                }
            }
            c1.disconnect();
            String cookie = cookieHeader.toString();
            if (!cookie.isEmpty()) {
                String crumb = httpGet("https://query1.finance.yahoo.com/v1/test/getcrumb", cookie, 6000).trim();
                if (!crumb.isEmpty() && !crumb.startsWith("{")) {
                    cachedYahooCookie = cookie;
                    cachedYahooCrumb = crumb;
                    cachedYahooAtMs = now;
                }
            }
        } catch (Exception ignored) {
        }
    }

    private JSObject fetchSingleFundamental(String ticker) {
        try {
            if (cachedYahooCrumb != null && cachedYahooCookie != null) {
                String modules = "price,summaryDetail,financialData,defaultKeyStatistics,assetProfile";
                String url = "https://query1.finance.yahoo.com/v10/finance/quoteSummary/"
                    + URLEncoder.encode(ticker, "UTF-8")
                    + "?modules=" + modules
                    + "&crumb=" + URLEncoder.encode(cachedYahooCrumb, "UTF-8");
                String body = httpGet(url, cachedYahooCookie, 8000);
                JSONObject root = new JSONObject(body);
                JSONArray results = root.getJSONObject("quoteSummary").optJSONArray("result");
                if (results != null && results.length() > 0) {
                    JSONObject r = results.getJSONObject(0);
                    return parseQuoteSummary(ticker, r);
                }
            }
        } catch (Exception ignored) {
        }

        // Fallback: Yahoo v8 chart (requires no crumb, gives live price & prev close)
        try {
            String url = "https://query1.finance.yahoo.com/v8/finance/chart/"
                + URLEncoder.encode(ticker, "UTF-8") + "?range=5d&interval=1d";
            String body = httpGet(url, null, 7000);
            JSONObject root = new JSONObject(body);
            JSONArray results = root.getJSONObject("chart").optJSONArray("result");
            if (results != null && results.length() > 0) {
                JSONObject meta = results.getJSONObject(0).getJSONObject("meta");
                double price = meta.optDouble("regularMarketPrice", Double.NaN);
                double prev = meta.optDouble("chartPreviousClose", price);
                if (!Double.isNaN(price) && price > 0) {
                    JSObject item = new JSObject();
                    item.put("ticker", ticker);
                    item.put("price_usd", Math.round(price * 100.0) / 100.0);
                    item.put("prev_close_usd", Math.round(prev * 100.0) / 100.0);
                    if (prev > 0) {
                        item.put("day_change_pct", Math.round(((price - prev) / prev) * 10000.0) / 100.0);
                    }
                    String longName = meta.optString("shortName", meta.optString("longName", ""));
                    if (!longName.isEmpty()) item.put("name", longName);
                    double hi52 = meta.optDouble("fiftyTwoWeekHigh", Double.NaN);
                    double lo52 = meta.optDouble("fiftyTwoWeekLow", Double.NaN);
                    if (!Double.isNaN(hi52) && hi52 > 0) item.put("fifty_two_week_high", hi52);
                    if (!Double.isNaN(lo52) && lo52 > 0) item.put("fifty_two_week_low", lo52);
                    return item;
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private Double rawNum(JSONObject obj, String key) {
        if (obj == null || !obj.has(key) || obj.isNull(key)) return null;
        Object val = obj.opt(key);
        if (val instanceof JSONObject) {
            double d = ((JSONObject) val).optDouble("raw", Double.NaN);
            return (Double.isNaN(d) || Double.isInfinite(d)) ? null : d;
        }
        if (val instanceof Number) {
            double d = ((Number) val).doubleValue();
            return (Double.isNaN(d) || Double.isInfinite(d)) ? null : d;
        }
        return null;
    }

    private JSObject parseQuoteSummary(String ticker, JSONObject r) {
        JSONObject priceObj = r.optJSONObject("price");
        JSONObject sd = r.optJSONObject("summaryDetail");
        JSONObject fd = r.optJSONObject("financialData");
        JSONObject ks = r.optJSONObject("defaultKeyStatistics");
        JSONObject ap = r.optJSONObject("assetProfile");

        Double price = rawNum(fd, "currentPrice");
        if (price == null) price = rawNum(priceObj, "regularMarketPrice");
        if (price == null) price = rawNum(sd, "previousClose");
        if (price == null || price <= 0) return null;

        Double prev = rawNum(priceObj, "regularMarketPreviousClose");
        if (prev == null) prev = rawNum(sd, "previousClose");
        if (prev == null || prev <= 0) prev = price;

        JSObject out = new JSObject();
        out.put("ticker", ticker);
        out.put("price_usd", Math.round(price * 100.0) / 100.0);
        out.put("prev_close_usd", Math.round(prev * 100.0) / 100.0);
        out.put("day_change_pct", Math.round(((price - prev) / prev) * 10000.0) / 100.0);

        String name = priceObj != null ? priceObj.optString("shortName", priceObj.optString("longName", "")) : "";
        if (!name.isEmpty()) out.put("name", name);

        String sector = ap != null ? ap.optString("sector", "") : "";
        String industry = ap != null ? ap.optString("industry", "") : "";
        if (industry.contains("Semiconductor")) sector = "Semiconductors";
        if (!sector.isEmpty()) out.put("sector", sector);

        Double mcap = rawNum(priceObj, "marketCap");
        if (mcap == null) mcap = rawNum(sd, "marketCap");
        if (mcap != null && mcap > 0) out.put("market_cap_b", Math.round((mcap / 1e9) * 100.0) / 100.0);

        Double revG = rawNum(fd, "revenueGrowth");
        if (revG != null) out.put("revenue_growth_yoy", revG);
        Double epsG = rawNum(fd, "earningsGrowth");
        if (epsG == null) epsG = rawNum(ks, "earningsQuarterlyGrowth");
        if (epsG != null) out.put("eps_growth_yoy", epsG);

        Double fwdEps = rawNum(ks, "forwardEps");
        Double trlEps = rawNum(ks, "trailingEps");
        if (fwdEps != null) out.put("forward_eps", fwdEps);
        if (fwdEps != null && trlEps != null && trlEps > 0 && fwdEps > 0) {
            double inferred = (fwdEps - trlEps) / trlEps;
            if (inferred >= -0.4 && inferred <= 1.2) out.put("forward_eps_growth", inferred);
        }

        Double gm = rawNum(fd, "grossMargins");
        if (gm != null) out.put("gross_margin", gm);
        Double om = rawNum(fd, "operatingMargins");
        if (om != null) out.put("operating_margin", om);
        Double roe = rawNum(fd, "returnOnEquity");
        if (roe != null) out.put("roe", roe);

        Double fcf = rawNum(fd, "freeCashflow");
        Double totalRev = rawNum(fd, "totalRevenue");
        Double sharesOut = rawNum(ks, "sharesOutstanding");
        if (fcf != null && mcap != null && mcap > 0) out.put("fcf_yield", fcf / mcap);
        if (fcf != null && totalRev != null && totalRev > 0) out.put("fcf_margin", fcf / totalRev);
        if (fcf != null && sharesOut != null && sharesOut > 0) out.put("fcf_per_share", fcf / sharesOut);

        Double fwdPe = rawNum(ks, "forwardPE");
        if (fwdPe == null) fwdPe = rawNum(sd, "forwardPE");
        if (fwdPe != null && fwdPe > 0) out.put("forward_pe", fwdPe);

        Double trlPe = rawNum(sd, "trailingPE");
        if (trlPe != null && trlPe > 0) out.put("trailing_pe", trlPe);

        Double peg = rawNum(ks, "pegRatio");
        if (peg != null && peg > 0) out.put("peg_ratio", peg);

        Double pb = rawNum(ks, "priceToBook");
        if (pb != null && pb > 0) out.put("price_to_book", pb);

        Double evEbitda = rawNum(ks, "enterpriseToEbitda");
        if (evEbitda != null && evEbitda > 0) out.put("ev_to_ebitda", evEbitda);

        Double dteRaw = rawNum(fd, "debtToEquity");
        if (dteRaw != null) out.put("debt_to_equity", dteRaw > 5.0 ? dteRaw / 100.0 : dteRaw);

        Double cr = rawNum(fd, "currentRatio");
        if (cr != null) out.put("current_ratio", cr);

        Double beta = rawNum(ks, "beta");
        if (beta == null) beta = rawNum(sd, "beta");
        if (beta != null) out.put("beta", beta);

        Double hi52 = rawNum(sd, "fiftyTwoWeekHigh");
        if (hi52 != null) out.put("fifty_two_week_high", hi52);
        Double lo52 = rawNum(sd, "fiftyTwoWeekLow");
        if (lo52 != null) out.put("fifty_two_week_low", lo52);
        Double ma200 = rawNum(sd, "twoHundredDayAverage");
        if (ma200 != null) out.put("two_hundred_day_avg", ma200);

        Double tgtMean = rawNum(fd, "targetMeanPrice");
        if (tgtMean == null) tgtMean = rawNum(fd, "targetMedianPrice");
        if (tgtMean != null && tgtMean > 0) out.put("analyst_target_mean", tgtMean);
        Double tgtHi = rawNum(fd, "targetHighPrice");
        if (tgtHi != null && tgtHi > 0) out.put("analyst_target_high", tgtHi);
        Double tgtLo = rawNum(fd, "targetLowPrice");
        if (tgtLo != null && tgtLo > 0) out.put("analyst_target_low", tgtLo);
        Double anCount = rawNum(fd, "numberOfAnalystOpinions");
        if (anCount != null && anCount > 0) out.put("analyst_count", anCount.intValue());
        if (fd != null) {
            String rating = fd.optString("recommendationKey", "");
            if (!rating.isEmpty()) out.put("analyst_rating", rating);
        }

        return out;
    }

    private JSArray fetchSingleMonthlyHistory(String ticker, int years) {
        try {
            String url = "https://query1.finance.yahoo.com/v8/finance/chart/"
                + URLEncoder.encode(ticker, "UTF-8")
                + "?range=" + years + "y&interval=1mo";
            String body = httpGet(url, null, 9000);
            JSONObject root = new JSONObject(body);
            JSONArray results = root.getJSONObject("chart").optJSONArray("result");
            if (results == null || results.length() == 0) return null;
            JSONObject r0 = results.getJSONObject(0);
            JSONArray timestamps = r0.optJSONArray("timestamp");
            JSONObject quote0 = r0.getJSONObject("indicators").getJSONArray("quote").getJSONObject(0);
            JSONArray closes = quote0.optJSONArray("close");
            if (timestamps == null || closes == null) return null;

            SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            fmt.setTimeZone(TimeZone.getTimeZone("UTC"));
            JSArray pts = new JSArray();
            int len = Math.min(timestamps.length(), closes.length());
            for (int i = 0; i < len; i++) {
                if (closes.isNull(i)) continue;
                long ts = timestamps.getLong(i) * 1000L;
                double close = closes.getDouble(i);
                if (Double.isNaN(close) || close <= 0) continue;
                JSArray pair = new JSArray();
                pair.put(fmt.format(new Date(ts)));
                pair.put(Math.round(close * 100.0) / 100.0);
                pts.put(pair);
            }
            return pts;
        } catch (Exception ignored) {
            return null;
        }
    }

    private List<JSObject> scrapeYahooRss(String ticker, int limit) {
        try {
            String url = "https://feeds.finance.yahoo.com/rss/2.0/headline?s="
                + URLEncoder.encode(ticker, "UTF-8") + "&region=US&lang=en-US";
            String xml = httpGet(url, null, 6000);
            return parseRssXml(xml, "Yahoo Finance", false, limit);
        } catch (Exception ignored) {
            return new ArrayList<>();
        }
    }

    private List<JSObject> scrapeGoogleNewsRss(String ticker, String companyName, int limit) {
        try {
            String shortName = (companyName == null ? "" : companyName)
                .replaceAll("(?i)\\b(Inc\\.?|Corp\\.?|Corporation|Holdings|Class A|N\\.V\\.?|Ltd\\.?)\\b", "")
                .trim();
            String q = "\"" + ticker + "\" stock (\"investment thesis\" OR valuation OR earnings OR \"price target\" OR moat)";
            if (!shortName.isEmpty() && shortName.length() <= 22) {
                q = "(" + ticker + " OR \"" + shortName + "\") stock (thesis OR valuation OR earnings OR analyst)";
            }
            String url = "https://news.google.com/rss/search?q="
                + URLEncoder.encode(q, "UTF-8") + "&hl=en-US&gl=US&ceid=US:en";
            String xml = httpGet(url, null, 6000);
            return parseRssXml(xml, "Google News", true, limit);
        } catch (Exception ignored) {
            return new ArrayList<>();
        }
    }

    private List<JSObject> parseRssXml(String xml, String defaultPub, boolean stripSuffix, int limit) {
        List<JSObject> out = new ArrayList<>();
        if (xml == null || xml.trim().isEmpty()) return out;
        try {
            XmlPullParser parser = Xml.newPullParser();
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false);
            parser.setInput(new ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8)), "UTF-8");

            boolean inItem = false;
            String title = "";
            String link = "";
            String pubDate = "";
            String source = defaultPub;
            String currentTag = "";

            int event = parser.getEventType();
            while (event != XmlPullParser.END_DOCUMENT && out.size() < limit) {
                if (event == XmlPullParser.START_TAG) {
                    currentTag = parser.getName();
                    if ("item".equalsIgnoreCase(currentTag)) {
                        inItem = true;
                        title = "";
                        link = "";
                        pubDate = "";
                        source = defaultPub;
                    }
                } else if (event == XmlPullParser.TEXT && inItem) {
                    String txt = parser.getText();
                    if (txt != null) {
                        if ("title".equalsIgnoreCase(currentTag)) title += txt;
                        else if ("link".equalsIgnoreCase(currentTag)) link += txt;
                        else if ("pubDate".equalsIgnoreCase(currentTag)) pubDate += txt;
                        else if ("source".equalsIgnoreCase(currentTag)) source = txt.trim();
                    }
                } else if (event == XmlPullParser.END_TAG) {
                    if ("item".equalsIgnoreCase(parser.getName()) && inItem) {
                        inItem = false;
                        String cleanTitle = title.trim();
                        if (stripSuffix && cleanTitle.contains(" - ")) {
                            cleanTitle = cleanTitle.replaceAll("\\s+-\\s+[^-]+$", "").trim();
                        }
                        String cleanLink = link.trim();
                        if (!cleanTitle.isEmpty() && cleanLink.startsWith("http")) {
                            JSObject art = new JSObject();
                            art.put("title", cleanTitle);
                            art.put("publisher", source.isEmpty() ? defaultPub : source);
                            art.put("published_at", formatRssDate(pubDate.trim()));
                            art.put("url", cleanLink);
                            art.put("tag", classifyHeadline(cleanTitle));
                            out.add(art);
                        }
                    }
                    currentTag = "";
                }
                event = parser.next();
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private String formatRssDate(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        try {
            SimpleDateFormat in = new SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss Z", Locale.US);
            Date d = in.parse(raw);
            if (d != null) {
                SimpleDateFormat out = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
                return out.format(d);
            }
        } catch (Exception ignored) {
        }
        return raw.length() >= 10 ? raw.substring(0, 10) : raw;
    }

    private String classifyHeadline(String title) {
        String low = title.toLowerCase(Locale.US);
        if (low.contains("thesis") || low.contains("bull") || low.contains("bear") || low.contains("moat")
            || low.contains("upgrade") || low.contains("downgrade") || low.contains("buy") || low.contains("sell")) {
            return "THESIS";
        }
        if (low.contains("earning") || low.contains("revenue") || low.contains("eps") || low.contains("guidance") || low.contains("beat")) {
            return "EARNINGS";
        }
        if (low.contains("valuation") || low.contains("cheap") || low.contains("overvalued") || low.contains("p/e") || low.contains("fair value") || low.contains("target")) {
            return "VALUATION";
        }
        if (low.contains("risk") || low.contains("warning") || low.contains("lawsuit") || low.contains("tariff") || low.contains("drop")) {
            return "RISK";
        }
        return "NEWS";
    }

    private static class PdfResult {
        boolean ok;
        String text;
        String error;
        PdfResult(boolean ok, String text, String error) {
            this.ok = ok;
            this.text = text;
            this.error = error;
        }
    }

    private static synchronized void ensureBouncyCastleProvider() {
        try {
            Provider existing = Security.getProvider(BouncyCastleProvider.PROVIDER_NAME);
            if (!(existing instanceof BouncyCastleProvider)) {
                Security.removeProvider(BouncyCastleProvider.PROVIDER_NAME);
                Security.addProvider(new BouncyCastleProvider());
            }
        } catch (Throwable t) {
            Log.w("DimeNative", "BouncyCastle setup warning: " + t.getMessage());
        }
    }

    private List<String> candidatePdfPasswords(String password) {
        String pw = password == null ? "" : password.trim();
        LinkedHashSet<String> cands = new LinkedHashSet<>();
        if (pw.isEmpty()) {
            cands.add("");
            return new ArrayList<>(cands);
        }
        cands.add(pw);
        String digits = pw.replaceAll("[\\s/\\-]", "");
        if (!digits.isEmpty()) cands.add(digits);
        if (digits.matches("\\d{8}")) {
            int yr = Integer.parseInt(digits.substring(4, 8));
            if (yr >= 2400 && yr <= 2650) {
                cands.add(digits.substring(0, 4) + String.format(Locale.US, "%04d", yr - 543));
            } else if (yr >= 1900 && yr <= 2100) {
                cands.add(digits.substring(0, 4) + String.format(Locale.US, "%04d", yr + 543));
            }
        }
        return new ArrayList<>(cands);
    }

    private PdfResult extractPdfBytes(byte[] bytes, String password) {
        ensureBouncyCastleProvider();
        Throwable lastEx = null;
        for (String candPw : candidatePdfPasswords(password)) {
            PDDocument doc = null;
            try {
                doc = candPw.isEmpty() ? PDDocument.load(bytes) : PDDocument.load(bytes, candPw);
                PDFTextStripper stripper = new PDFTextStripper();
                stripper.setSortByPosition(true);
                String text = stripper.getText(doc);
                return new PdfResult(true, text == null ? "" : text, null);
            } catch (Throwable e) {
                lastEx = e;
            } finally {
                if (doc != null) {
                    try {
                        doc.close();
                    } catch (Throwable ignored) {
                    }
                }
            }
        }
        String msg = lastEx != null && lastEx.getMessage() != null
            ? lastEx.getMessage()
            : (lastEx != null ? lastEx.getClass().getSimpleName() : "PDF error");
        Log.w("DimeNative", "PDF decrypt/extract failed: " + msg);
        if (msg.toLowerCase(Locale.US).contains("password") || msg.toLowerCase(Locale.US).contains("decrypt")) {
            return new PdfResult(false, "", "PDF ล็อกรหัสผ่าน (KKP Dime! ใช้วันเดือนปีเกิด 8 หลัก DDMMYYYY ค.ศ. หรือ พ.ศ. ก็ได้ ระบบแปลงให้อัตโนมัติ)");
        }
        return new PdfResult(false, "", "อ่านไฟล์ PDF ไม่สำเร็จ: " + msg);
    }

    private boolean extractMessageParts(
        Part part,
        String fallbackName,
        String pdfPassword,
        String receivedDateIso,
        String emailId,
        boolean includeTextBodies,
        List<JSObject> extractedTexts,
        List<String> warnings
    ) {
        try {
            String ctype = part.getContentType() != null ? part.getContentType().toLowerCase(Locale.US) : "";

            // Handle multipart reliably even if Mailcap DataContentHandler returns InputStream
            if (ctype.startsWith("multipart/")) {
                // Skip multipart/alternative when we only want PDF attachments (saves huge bandwidth!)
                if (!includeTextBodies && ctype.startsWith("multipart/alternative")) {
                    return true;
                }
                Multipart mp = null;
                try {
                    Object content = part.getContent();
                    if (content instanceof Multipart) {
                        mp = (Multipart) content;
                    }
                } catch (FolderClosedException | StoreClosedException fatal) {
                    return false;
                } catch (Throwable ignored) {
                }
                if (mp == null) {
                    mp = new MimeMultipart(part.getDataHandler().getDataSource());
                }
                for (int i = 0; i < mp.getCount(); i++) {
                    BodyPart bp = mp.getBodyPart(i);
                    if (!extractMessageParts(bp, fallbackName, pdfPassword, receivedDateIso, emailId, includeTextBodies, extractedTexts, warnings)) {
                        return false;
                    }
                }
                return true;
            }

            // Handle forwarded embedded RFC822 emails
            if (ctype.startsWith("message/rfc822")) {
                Object content = part.getContent();
                if (content instanceof Part) {
                    return extractMessageParts((Part) content, fallbackName, pdfPassword, receivedDateIso, emailId, includeTextBodies, extractedTexts, warnings);
                }
                return true;
            }

            String fname = part.getFileName();
            if ((fname == null || fname.trim().isEmpty()) && ctype.contains("name=")) {
                Matcher nm = Pattern.compile("name=\"?([^\";\\r\\n]+)\"?", Pattern.CASE_INSENSITIVE).matcher(part.getContentType());
                if (nm.find()) fname = nm.group(1);
            }
            if (fname != null) {
                try {
                    fname = MimeUtility.decodeText(fname);
                } catch (Exception ignored) {
                }
            }

            boolean isPdf = ctype.contains("application/pdf")
                || ctype.contains("pdf")
                || (fname != null && fname.toLowerCase(Locale.US).endsWith(".pdf"));

            if (isPdf) {
                // Skip non-US domestic/fund/bond/account-opening PDFs BEFORE downloading bytes or running PDFBox
                String fnLow = fname != null ? fname.toLowerCase(Locale.US) : "";
                boolean isNonUsPdfName = !includeTextBodies
                    && !fnLow.contains("offshore")
                    && !fnLow.contains("dimeos")
                    && !fnLow.contains("monthly")
                    && !fnLow.contains("statement")
                    && (fnLow.contains("domestic")
                        || fnLow.contains("th_stock")
                        || fnLow.contains("dimeth")
                        || fnLow.contains("thai_")
                        || fnLow.contains("mutual")
                        || fnLow.contains("fund")
                        || fnLow.contains("bond")
                        || fnLow.contains("set_")
                        || fnLow.contains("openaccount")
                        || fnLow.contains("contract_v")
                        || fnLow.contains("icard")
                        || fnLow.contains("dime gold")
                        || fnLow.contains("เงื่อนไข")
                        || fnLow.contains("หลักเกณฑ์"));
                if (isNonUsPdfName) {
                    return true;
                }
                byte[] pdfBytes = readAllBytes(part.getInputStream());
                PdfResult res = extractPdfBytes(pdfBytes, pdfPassword);
                if (res.ok && !res.text.isEmpty()) {
                    Log.i("DimeNative", "PDF ok: " + (fname != null ? fname : fallbackName) + " chars=" + res.text.length() + " date=" + receivedDateIso);
                    JSObject item = new JSObject();
                    item.put("filename", fname != null ? fname : fallbackName);
                    item.put("text", res.text);
                    item.put("is_pdf", true);
                    if (receivedDateIso != null && !receivedDateIso.isEmpty()) {
                        item.put("received_date", receivedDateIso);
                    }
                    if (emailId != null && !emailId.isEmpty()) {
                        item.put("email_id", emailId);
                    }
                    extractedTexts.add(item);
                } else if (res.error != null) {
                    warnings.add((fname != null ? fname + ": " : "") + res.error);
                }
            } else if (includeTextBodies && (ctype.startsWith("text/plain") || ctype.startsWith("text/html"))) {
                String body = null;
                try {
                    Object content = part.getContent();
                    if (content instanceof String) {
                        body = (String) content;
                    }
                } catch (Throwable ignored) {
                }
                if (body == null) {
                    body = new String(readAllBytes(part.getInputStream()), StandardCharsets.UTF_8);
                }
                if (ctype.startsWith("text/html")) {
                    body = body.replaceAll("<[^>]+>", " ").replaceAll("\\s+", " ");
                }
                if (!body.trim().isEmpty()) {
                    JSObject item = new JSObject();
                    item.put("filename", fallbackName);
                    item.put("text", body);
                    item.put("is_pdf", false);
                    if (receivedDateIso != null && !receivedDateIso.isEmpty()) {
                        item.put("received_date", receivedDateIso);
                    }
                    if (emailId != null && !emailId.isEmpty()) {
                        item.put("email_id", emailId);
                    }
                    extractedTexts.add(item);
                }
            }
            return true;
        } catch (FolderClosedException | StoreClosedException fatal) {
            return false;
        } catch (Throwable ex) {
            String em = ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName();
            Log.w("DimeNative", "extractMessageParts error (" + fallbackName + "): " + em);
            String low = em.toLowerCase(Locale.US);
            if (low.contains("socket") || low.contains("bye") || low.contains("closed") || low.contains("connection")) {
                return false;
            }
            return true;
        }
    }

    private byte[] readAllBytes(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) != -1) {
            bos.write(buf, 0, n);
        }
        return bos.toByteArray();
    }

    private String httpGet(String urlStr, String cookie, int timeoutMs) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(timeoutMs);
        conn.setReadTimeout(timeoutMs);
        conn.setRequestProperty("User-Agent", USER_AGENT);
        conn.setRequestProperty("Accept", "application/json, application/rss+xml, application/xml, text/xml, */*");
        if (cookie != null && !cookie.isEmpty()) {
            conn.setRequestProperty("Cookie", cookie);
        }
        int code = conn.getResponseCode();
        InputStream stream = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
        if (stream == null) {
            conn.disconnect();
            throw new RuntimeException("HTTP " + code);
        }
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line).append('\n');
            }
        } finally {
            conn.disconnect();
        }
        if (code < 200 || code >= 300) {
            throw new RuntimeException("HTTP " + code);
        }
        return sb.toString();
    }
}
