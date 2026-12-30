# ช่วยจัด (ChuaiJad) — Dime! US Portfolio Co-Pilot

แอปมือถือ Android (**`ช่วยจัด`**) และเว็บแดชบอร์ดสรุปพอร์ตหุ้นสหรัฐฯ บนแอป **Dime! (KKP Securities)** แบบครบวงจร — ดึงใบยืนยันซื้อขาย (Confirmation Note) และ Monthly Statement จาก**อีเมลของคุณเอง**มาสรุปกำไรขาดทุนสะสมตั้งแต่เริ่มลงทุน (Realized / Unrealized / ปันผล / XIRR) พร้อมระบบคัดหุ้นและปรับพอร์ตตามแนวทางการลงทุนของคุณ (**VI + Growth**, **VI คุ้มค่า**, **Growth**, **Quality**, **มั่นคง**) โดยคำนวณค่าคอมฯ และสิทธิ์ Free Trade ของ Dime! ให้อัตโนมัติ

> **ความเป็นส่วนตัว 100% (Local-First / On-Device):** ข้อมูลพอร์ต อีเมล App Password รหัสเปิด PDF และฐานข้อมูลทั้งหมดทำงานและจัดเก็บอยู่เฉพาะบนเครื่องของคุณเท่านั้น (บนมือถือ Android ทำงานแบบ Standalone ในเครื่องโดยไม่ต้องเปิดเซิร์ฟเวอร์คอมพิวเตอร์)

---

## ดาวน์โหลดแอป Android (`ช่วยจัด`)

ติดตั้งไฟล์ **`ChuaiJad-v1.0.apk`** ได้ทันทีจากหน้า **[GitHub Releases](https://github.com/pakornsr/chuaijad-app/releases)** โดยไม่ต้องรัน Backend บนคอมพิวเตอร์:

- **Standalone 100% บนมือถือ**: คำนวณคะแนนหุ้น, Fair Value 3 โมเดล, ปรับพอร์ต, XIRR และ Backtest ภายในเครื่อง
- **ราคาตลาดและอัตราแลกเปลี่ยนสด**: ดึงราคาหุ้น US, เป้าหมายนักวิเคราะห์ และค่าเงิน USD/THB จาก Yahoo Finance โดยตรง
- **ซิงก์อีเมล & ถอดรหัส PDF KKP บนเครื่อง**: รองรับ IMAP SSL (Gmail / Outlook / iCloud / Yahoo) + ถอดรหัส PDF ที่ใส่รหัสวันเกิด (`DDMMYYYY` พ.ศ./ค.ศ.) บน Android โดยตรง
- **5 แนวทางการลงทุน (Investment Approaches)**: สลับแนวทางคัดหุ้นและจัดพอร์ตได้ทันที — `VI + Growth` (ค่าเริ่มต้น), `VI คุ้มค่า`, `Growth`, `Quality`, และ `มั่นคง`

### วิธี Build ไฟล์ APK ด้วยตัวเอง

ต้องมี **Node.js 18+**, **Java JDK 21**, และ **Android SDK**:

```bash
cd frontend
npm install
npm run build:mobile
npx cap copy android
cd ..
./scripts/build-apk.sh
# ได้ไฟล์ ช่วยจัด.apk ที่ root ของโปรเจ็ค
```

---

## จุดเด่นหลัก

- **ซิงก์จากอีเมลของคุณเองอัตโนมัติ (Email IMAP Auto-Sync)**: เชื่อมต่อ Gmail / Outlook / iCloud / Yahoo เพื่อดึงอีเมลใบยืนยันการซื้อขายจาก KKP / Dime! (`no-reply@dime.co.th`, `kkpfg`) และถอดรหัสไฟล์ PDF อัตโนมัติ (รองรับวันเกิด 8 หลักทั้ง พ.ศ. และ ค.ศ. ระบบแปลงให้อัตโนมัติ)
- **รองรับการนำเข้าหลายช่องทาง**: นอกจากซิงก์อีเมลอัตโนมัติ ยังรองรับการอัปโหลด `.pdf` / `.eml` / `.csv`, แปะข้อความจาก iPhone Live Text (**Smart Paste**), กรอกพอร์ตตรง, หรือวางไฟล์ลงโฟลเดอร์ `inbox/`
- **สรุปผลตอบแทนตั้งแต่เริ่มลงทุน (Since-Inception Ledger)**: คำนวณมูลค่าพอร์ตทั้ง **THB / USD**, กำไรที่ขายไปแล้ว (Realized P&L), กำไรที่ถืออยู่ (Unrealized), ปันผล, ค่าคอมฯ รวม, Win Rate และ **XIRR ต่อปี**
- **3-Model Valuation & GARP+ Scoring**: ให้คะแนน Growth / Value / Quality (`0–100`) ผสาน Fair Value 3 โมเดล (DCF + GARP P/E + Wall St. Target) พร้อม Investment Thesis และลิงก์ข่าว/บทวิเคราะห์ต้นฉบับ
- **Dime!-Native Rebalancer**: สร้างคำสั่งซื้อ/ขายเป็นบาทและเศษหุ้นตามกฎ Dime! (ขั้นต่ำ 50 บาท, Smart Commission + VAT, SEC/TAF fee, จัดสรรสิทธิ์ Free Trade 1 หรือ 5 ครั้ง/เดือนให้ไม้ใหญ่สุดเพื่อประหยัดค่าคอมฯ สูงสุด)
- **Backtester & Daily Drift Monitor**: ทดสอบกลยุทธ์ย้อนหลัง 1–5 ปีเทียบ QQQ/SPY และแจ้งเตือนเมื่อสัดส่วนพอร์ตเบี่ยงเบนหรือหุ้นเข้าโซน Overheated (รองรับ Discord/Slack Webhook)

---

## เริ่มต้นใช้งาน (3 นาที)

### ข้อกำหนดเบื้องต้น
- **Python 3.11+**
- **Node.js 18+** และ `npm`

### 1. ดาวน์โหลดและติดตั้ง

```bash
git clone https://github.com/pakornsr/chuaijad-app.git
cd chuaijad-app

# ติดตั้ง Python dependencies
python3 -m pip install -r backend/requirements.txt

# ติดตั้ง Frontend dependencies
cd frontend && npm install && cd ..
```

### 2. เปิดใช้งานแดชบอร์ด

**macOS / Linux:**
```bash
chmod +x dime start.sh
./dime
```

**Windows (PowerShell — เปิด 2 หน้าต่าง):**
```powershell
# หน้าต่างที่ 1: รัน Backend API (:8010)
python -m uvicorn backend.api:app --host 127.0.0.1 --port 8010

# หน้าต่างที่ 2: รัน Frontend Dashboard (:3010)
cd frontend
npm run build
npm run start
```

จากนั้นเปิดเบราว์เซอร์ไปที่ **http://127.0.0.1:3010**
*(ครั้งแรกจะเปิดขึ้นในโหมด Demo เพื่อให้เห็นหน้าตาและทดลองเล่นก่อน เมื่อเชื่อมอีเมลหรือนำเข้าพอร์ตจริง ระบบจะแทนที่ข้อมูลตัวอย่างทันที)*

---

## วิธีเชื่อมต่อกับอีเมล (Mail) ของคุณเอง

ระบบรองรับทั้งการตั้งค่าผ่าน **หน้าเว็บ** และผ่าน **Terminal** โดยเลือกทำแบบใดแบบหนึ่ง:

### เตรียมรหัสผ่านสำหรับอีเมลของคุณ
1. **กรณีใช้ Gmail (แนะนำ)**:
   - เปิด **2-Step Verification** ในบัญชี Google ของคุณก่อน
   - เข้าไปสร้าง **Google App Password 16 หลัก** ที่ [https://myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) (ตั้งชื่อเช่น `Dime Portfolio`)
   - *หมายเหตุ: ต้องใช้ App Password 16 หลัก ไม่ใช่รหัสผ่าน Gmail ปกติ*
2. **กรณีใช้ผู้ให้บริการอื่น**:
   - **Outlook / Hotmail**: `outlook.office365.com`
   - **iCloud Mail**: `imap.mail.me.com` (สร้าง App-Specific Password ที่ appleid.apple.com)
   - **Yahoo Mail**: `imap.mail.yahoo.com` (สร้าง App Password ใน Yahoo Account Security)
3. **รหัสเปิดไฟล์ PDF ของ KKP Dime!**: วันเดือนปีเกิด 8 หลัก (`DDMMYYYY`) ใส่ได้ทั้ง **พ.ศ.** (เช่น `01012535`) หรือ **ค.ศ.** (เช่น `01011992`) ระบบจะลองแปลงให้โดยอัตโนมัติ

### วิธี A: เชื่อมต่อผ่านหน้าเว็บ (ง่ายที่สุด)
1. เปิด **http://127.0.0.1:3010** แล้วกดปุ่ม **"เชื่อมพอร์ต Dime! US"** (หรือ **"จัดการการเชื่อม / นำเข้าไฟล์"** ที่แถบซ้าย)
2. เลือกแท็บ **"ซิงก์อีเมลอัตโนมัติ (IMAP)"**
3. เลือกผู้ให้บริการอีเมล (หรือพิมพ์อีเมลแล้วระบบจะเลือก IMAP Host ให้เอง), กรอก **App Password 16 หลัก** และ **รหัสเปิด PDF KKP**
4. กด **"ทดสอบค้นหาอีเมล Dime!"** เพื่อตรวจสอบรายการที่พบ แล้วกด **"ซิงก์และบันทึกทันที"**
5. ครั้งถัดไปแค่กดปุ่ม **"ซิงก์อีเมล Dime!"** บนแดชบอร์ด หรือปล่อยให้ระบบซิงก์อัตโนมัติทุกวันเวลา 20:00 น.

### วิธี B: เชื่อมต่อผ่าน Terminal CLI
```bash
# ตั้งค่าอีเมล + App Password + รหัส PDF ครั้งเดียว (เก็บเฉพาะในเครื่องสิทธิ์ 600)
./dime setup-email

# สั่งดึงอีเมลล่าสุด + อัปเดตราคาหุ้น + สรุปพอร์ตบน Terminal
./dime sync
```

### วิธี C: ตั้งค่าผ่านไฟล์ `.env` (ทางเลือก)
คัดลอก `.env.example` เป็น `.env` แล้วกรอกค่าอีเมลของคุณเอง (ไฟล์ `.env` ถูกกันไว้ใน `.gitignore` แล้ว):
```bash
cp .env.example .env
```

### วิธี D: ไม่อยากต่อ IMAP? ใช้ไฟล์หรือ Smart Paste ได้เลย
- **อัปโหลดไฟล์ PDF / EML / CSV**: ดาวน์โหลดใบยืนยันซื้อขายหรือ Monthly Statement จากอีเมล แล้วอัปโหลดในแท็บ **"ไฟล์ PDF / EML / รูปแคป"** (หรือโยนไฟล์ลงโฟลเดอร์ `inbox/` แล้วรัน `./dime sync`)
- **Smart Paste / iPhone Live Text**: แคปหน้าจอพอร์ตในแอป Dime! → คัดลอกข้อความ → วางในแท็บ **"แปะข้อความ / Live Text"**
- **กรอกพอร์ตเอง**: เลือกแท็บ **"กรอกพอร์ตจริง"** เพื่อใส่ Ticker, Shares และ Avg Cost โดยตรง

---

## คำสั่ง Terminal ทั้งหมด

```bash
./dime                  # เปิด Backend (:8010) + Dashboard (:3010) และเปิดเบราว์เซอร์
./dime setup-email      # ตั้งค่าอีเมล IMAP + รหัส PDF ครั้งเดียว
./dime sync             # ดึงอีเมลล่าสุด + อ่านไฟล์ใน inbox/ + อัปเดตราคาตลาด + สรุปยอด
./dime plan 15000       # พิมพ์คำสั่งปรับพอร์ตสำหรับเงินเติมใหม่ 15,000 บาท
./dime thesis NVDA      # ดึง Investment Thesis และลิงก์ข่าว/บทวิเคราะห์ล่าสุดของหุ้น
```

---

## โครงสร้างโปรเจ็ค

- `backend/api.py` — FastAPI REST API (`:8010`)
- `backend/cli.py` — Terminal workflow (`setup-email`, `sync`, `plan`, `thesis`)
- `backend/database.py` — SQLite WAL ledger (`data/dime_portfolio.db`, สร้างอัตโนมัติเมื่อรันครั้งแรก)
- `backend/services/dime_connector.py` — IMAP Email Auto-Sync, `.eml` parser, Smart Paste & Screenshot Vision
- `backend/services/importer.py` — KKP/Dime! PDF Monthly Statement & Trade Confirmation parser + CSV importer
- `backend/engine/` — GARP+ Scoring, 3-Model Valuation, Dime! Fee-Aware Rebalancer, Lifetime Performance (XIRR), Backtester
- `frontend/` — Next.js 15 + Tailwind CSS + Recharts Dashboard (`:3010`) + Standalone On-Device Engine (`frontend/src/lib/native/`)
- `frontend/android/` — Capacitor Android App (`ช่วยจัด`) พร้อม Native Java Plugin (`DimeNativePlugin.java`) สำหรับ Yahoo Finance, RSS ข่าว, PDFBox ถอดรหัส PDF KKP และ IMAPS Email Sync
- `scripts/build-apk.sh` — สคริปต์สร้างไฟล์ `ช่วยจัด.apk`

---

## ทดสอบระบบ (Tests)

```bash
python3 -m pytest backend/tests -v
```

---

## ข้อจำกัดความรับผิดชอบ (Disclaimer)

โปรเจ็คนี้จัดทำขึ้นเพื่อช่วยสรุปข้อมูลพอร์ตและประกอบการวิเคราะห์การลงทุนส่วนบุคคลเท่านั้น ไม่ใช่คำแนะนำการลงทุน และไม่ได้เชื่อมต่อระบบส่งคำสั่งซื้อขายกับ KKP / Dime! โดยตรง ผู้ใช้งานควรตรวจสอบความถูกต้องของรายการซื้อขายและตัดสินใจลงทุนด้วยตนเองเสมอ
