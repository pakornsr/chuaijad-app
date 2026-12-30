# ช่วยจัด (ChuaiJad)

แอป Android และเว็บแดชบอร์ดสำหรับสรุปพอร์ตหุ้นสหรัฐฯ บนแอป Dime! (KKP Securities) โดยดึงใบยืนยันซื้อขาย (Confirmation Note) และ Monthly Statement จากอีเมลของคุณเองมาคำนวณกำไรขาดทุนสะสม (Realized, Unrealized, ปันผล, XIRR) พร้อมช่วยคัดหุ้นและคำนวณแผนปรับพอร์ตตามแนวทางที่เลือก เช่น VI + Growth, VI คุ้มค่า, Growth, Quality และมั่นคง โดยคิดค่าคอมฯ และสิทธิ์ Free Trade ของ Dime! ให้ในตัว

ข้อมูลพอร์ต อีเมล App Password รหัสเปิด PDF และฐานข้อมูลทั้งหมดเก็บและประมวลผลอยู่บนเครื่องของคุณเท่านั้น ตัวแอป Android ทำงานได้เองโดยไม่ต้องเปิดเซิร์ฟเวอร์บนคอมพิวเตอร์

## แอป Android

ดาวน์โหลดไฟล์ `ChuaiJad-v1.0.apk` ได้จากหน้า [GitHub Releases](https://github.com/pakornsr/chuaijad-app/releases) แล้วติดตั้งได้เลย ตัวแอปทำงานแบบ Standalone บนมือถือ:

- คำนวณคะแนนหุ้น, Fair Value 3 โมเดล, แผนปรับพอร์ต, XIRR และ Backtest ในเครื่อง
- ดึงราคาหุ้น US, เป้าหมายนักวิเคราะห์ และอัตราแลกเปลี่ยน USD/THB จาก Yahoo Finance โดยตรง
- ซิงก์อีเมลผ่าน IMAP SSL (Gmail, Outlook, iCloud, Yahoo) และถอดรหัส PDF ของ KKP ที่ล็อกด้วยวันเกิด (`DDMMYYYY` พ.ศ. หรือ ค.ศ.)
- สลับแนวทางการลงทุนได้ 5 แบบ: `VI + Growth` (ค่าเริ่มต้น), `VI คุ้มค่า`, `Growth`, `Quality` และ `มั่นคง`

### Build APK เอง

ต้องมี Node.js 18+, Java JDK 21 และ Android SDK:

```bash
cd frontend
npm install
npm run build:mobile
npx cap copy android
cd ..
./scripts/build-apk.sh
# ได้ไฟล์ ช่วยจัด.apk ที่ root ของโปรเจกต์
```

## ความสามารถหลัก

- ซิงก์อีเมลอัตโนมัติผ่าน IMAP เพื่อดึงใบยืนยันซื้อขายจาก KKP / Dime! (`no-reply@dime.co.th`, `kkpfg`) และถอดรหัสไฟล์ PDF ให้
- นำเข้าข้อมูลได้หลายทาง ทั้งอัปโหลด `.pdf`, `.eml`, `.csv`, วางข้อความจาก Live Text (Smart Paste), กรอกพอร์ตเอง หรือวางไฟล์ไว้ในโฟลเดอร์ `inbox/`
- สรุปผลตอบแทนตั้งแต่เริ่มลงทุนทั้งสกุล THB และ USD แยก Realized P&L, Unrealized, ปันผล, ค่าคอมฯ รวม, Win Rate และ XIRR ต่อปี
- ให้คะแนน Growth, Value และ Quality (0–100) พร้อม Fair Value จาก 3 โมเดล (DCF, GARP P/E, Wall St. Target), Investment Thesis และลิงก์ข่าวหรือบทวิเคราะห์ต้นฉบับ
- คำนวณแผนปรับพอร์ตตามเงื่อนไขของ Dime! (ขั้นต่ำ 50 บาท, Smart Commission + VAT, SEC/TAF fee และจัดสรรสิทธิ์ Free Trade 1 หรือ 5 ครั้งต่อเดือนให้กับไม้ที่ใหญ่สุด)
- มี Backtest ย้อนหลัง 1–5 ปีเทียบ QQQ/SPY และแจ้งเตือนเมื่อสัดส่วนพอร์ตคลาดเคลื่อนหรือหุ้นเริ่มร้อนแรง (รองรับ Discord และ Slack Webhook)

## เริ่มใช้งานบนคอมพิวเตอร์

ต้องมี Python 3.11+ และ Node.js 18+

### 1. ติดตั้ง

```bash
git clone https://github.com/pakornsr/chuaijad-app.git
cd chuaijad-app

python3 -m pip install -r backend/requirements.txt
cd frontend && npm install && cd ..
```

### 2. รันแดชบอร์ด

**macOS / Linux**
```bash
chmod +x dime start.sh
./dime
```

**Windows (PowerShell เปิด 2 หน้าต่าง)**
```powershell
# หน้าต่างที่ 1: Backend API (:8010)
python -m uvicorn backend.api:app --host 127.0.0.1 --port 8010

# หน้าต่างที่ 2: Frontend Dashboard (:3010)
cd frontend
npm run build
npm run start
```

เปิดเบราว์เซอร์ที่ `http://127.0.0.1:3010` ครั้งแรกจะแสดงข้อมูลตัวอย่างเพื่อให้ลองใช้งานก่อน เมื่อเชื่อมอีเมลหรือนำเข้าพอร์ตจริง ข้อมูลตัวอย่างจะถูกแทนที่

## การเชื่อมต่ออีเมล

เลือกตั้งค่าได้ทั้งผ่านหน้าเว็บและ Terminal

### สิ่งที่ต้องเตรียม
1. **Gmail (แนะนำ)**: เปิด 2-Step Verification ในบัญชี Google แล้วสร้าง App Password 16 หลักที่ https://myaccount.google.com/apppasswords (ใช้ App Password แทนรหัสผ่าน Gmail ปกติ)
2. **ผู้ให้บริการอื่น**:
   - Outlook / Hotmail: `outlook.office365.com`
   - iCloud Mail: `imap.mail.me.com` (สร้าง App-Specific Password ที่ appleid.apple.com)
   - Yahoo Mail: `imap.mail.yahoo.com` (สร้าง App Password ใน Yahoo Account Security)
3. **รหัสเปิดไฟล์ PDF ของ KKP Dime!**: วันเดือนปีเกิด 8 หลัก (`DDMMYYYY`) ใส่ได้ทั้ง พ.ศ. (เช่น `01012535`) หรือ ค.ศ. (เช่น `01011992`)

### วิธี A: ตั้งค่าผ่านหน้าเว็บ
1. เปิด `http://127.0.0.1:3010` แล้วกด "เชื่อมพอร์ต Dime! US" (หรือ "จัดการการเชื่อม / นำเข้าไฟล์" ที่แถบซ้าย)
2. ไปที่แท็บ "ซิงก์อีเมลอัตโนมัติ (IMAP)"
3. เลือกผู้ให้บริการ กรอก App Password 16 หลัก และรหัสเปิด PDF ของ KKP
4. กด "ทดสอบค้นหาอีเมล Dime!" เพื่อเช็กรายการ แล้วกด "ซิงก์และบันทึกทันที"
5. ครั้งต่อไปกด "ซิงก์อีเมล Dime!" บนแดชบอร์ด หรือปล่อยให้ซิงก์อัตโนมัติทุกวันเวลา 20:00 น.

### วิธี B: ตั้งค่าผ่าน Terminal
```bash
# ตั้งค่าอีเมล App Password และรหัส PDF (เก็บในเครื่องด้วยสิทธิ์ 600)
./dime setup-email

# ดึงอีเมลล่าสุด อัปเดตราคาหุ้น และสรุปพอร์ต
./dime sync
```

### วิธี C: ตั้งค่าผ่าน `.env`
คัดลอก `.env.example` เป็น `.env` แล้วกรอกข้อมูลอีเมล (ไฟล์ `.env` อยู่ใน `.gitignore` แล้ว):
```bash
cp .env.example .env
```

### วิธี D: ไม่เชื่อมต่อ IMAP
- อัปโหลดไฟล์ PDF, EML หรือ CSV ในแท็บ "ไฟล์ PDF / EML / รูปแคป" หรือวางไฟล์ในโฟลเดอร์ `inbox/` แล้วรัน `./dime sync`
- คัดลอกข้อความจากรูปแคปพอร์ต (เช่น iPhone Live Text) ไปวางในแท็บ "แปะข้อความ / Live Text"
- กรอก Ticker, Shares และ Avg Cost เองในแท็บ "กรอกพอร์ตจริง"

## คำสั่ง Terminal

```bash
./dime                  # เปิด Backend (:8010) และ Dashboard (:3010) พร้อมเปิดเบราว์เซอร์
./dime setup-email      # ตั้งค่าอีเมล IMAP และรหัส PDF
./dime sync             # ดึงอีเมลล่าสุด อ่านไฟล์ใน inbox/ อัปเดตราคาตลาด และสรุปยอด
./dime plan 15000       # ดูคำสั่งปรับพอร์ตสำหรับเงินเติมใหม่ 15,000 บาท
./dime thesis NVDA      # ดึง Investment Thesis และลิงก์ข่าวหรือบทวิเคราะห์ล่าสุด
```

## โครงสร้างโปรเจกต์

- `backend/api.py` - FastAPI REST API (`:8010`)
- `backend/cli.py` - คำสั่ง Terminal (`setup-email`, `sync`, `plan`, `thesis`)
- `backend/database.py` - SQLite WAL (`data/dime_portfolio.db` สร้างอัตโนมัติเมื่อรันครั้งแรก)
- `backend/services/dime_connector.py` - ซิงก์อีเมล IMAP, แปลงไฟล์ `.eml`, Smart Paste และ Screenshot Vision
- `backend/services/importer.py` - อ่าน PDF Monthly Statement / Trade Confirmation ของ KKP/Dime! และนำเข้า CSV
- `backend/engine/` - โมดูลคะแนน GARP+, Fair Value 3 โมเดล, ปรับพอร์ตคิดค่าธรรมเนียม, XIRR และ Backtest
- `frontend/` - Next.js 15, Tailwind CSS, Recharts (`:3010`) และเอนจินทำงานในเครื่อง (`frontend/src/lib/native/`)
- `frontend/android/` - แอป Android (Capacitor) และ `DimeNativePlugin.java` สำหรับดึงข้อมูล Yahoo Finance, RSS ข่าว, ถอดรหัส PDF ด้วย PDFBox และซิงก์อีเมลผ่าน IMAPS
- `scripts/build-apk.sh` - สคริปต์สร้างไฟล์ `ช่วยจัด.apk`

## ทดสอบ

```bash
python3 -m pytest backend/tests -v
```

## หมายเหตุ

โปรเจกต์นี้ทำไว้เพื่อช่วยสรุปพอร์ตและประกอบการวิเคราะห์การลงทุนส่วนตัว ไม่ใช่คำแนะนำการลงทุน และไม่ได้เชื่อมต่อระบบส่งคำสั่งซื้อขายกับ KKP หรือ Dime! โดยตรง ควรตรวจสอบรายการและตัดสินใจด้วยตนเองเสมอ
