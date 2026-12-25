# PrintPulse — Real-Time Printing Platform

Production printing platform with zero sample/demo accounts:
- **Customer Mobile App (PWA)** — `/customer/`
- **Provider Mobile App (PWA)** — `/provider/` (Print Shops & print-only Printer Owners)
- **Admin Console** — `/admin/` (First-run Admin setup screen locks permanently once configured)
- **Portal Hub** — `/`
- **Backend** — Node.js + Express + WebSockets (`ws`) + SQLite (`node:sqlite`) + `pdf-lib` + Razorpay UPI & Webhook adapter

## Run Locally

```bash
npm run build
npm start
```

Or double-click `start.bat` on Windows.

## First-Time Setup

1. Open `/admin/` and create your **Admin account** (first-run setup permanently disables itself once an admin exists).
2. Configure **Price Limits**, **Commission Rate** (default `₹0.25/page`), **Ad Banners**, and optionally your live **Razorpay API Keys & Webhook Secret** under **Live & Settings**.
3. Customers, Print Shops, and Printer Owners can register directly on `/customer/` and `/provider/`.

## Public Deployment

Use the included `Dockerfile`, `render.yaml`, and `.env.example` for HTTPS hosting (required for mobile GPS, microphone recording, and live Razorpay webhooks).
