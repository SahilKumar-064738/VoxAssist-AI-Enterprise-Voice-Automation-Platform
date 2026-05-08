# AI Voice Agent v2.0

A production-ready, fully modular AI Voice Agent built on Twilio + Groq (LLaMA 3.3).  
Supports bilingual calls (English + Hindi), user memory, appointment scheduling, lead capture, and a plug-and-play feature system.

---

## Architecture

```
ai-voice-agent/
├── src/
│   ├── index.js                  ← Express server + boot
│   ├── features/
│   │   └── registry.js           ← Auto-loads all features from /features/
│   ├── routes/
│   │   ├── outbound.js           ← Main voice conversation loop
│   │   └── admin.js              ← Admin/reporting API
│   ├── session/
│   │   └── manager.js            ← Per-call in-memory session store
│   ├── rag/
│   │   └── engine.js             ← Keyword-based knowledge retrieval
│   └── utils/
│       ├── ai.js                 ← Groq LLM wrapper (bilingual)
│       ├── twiml.js              ← TwiML response builders
│       ├── storage.js            ← File-based persistence helpers
│       └── validators.js         ← Input validation + sanitization
│
├── features/                     ← ONE FOLDER PER FEATURE
│   ├── language-support/         ← EN + HI detection and voice profiles
│   ├── user-audit/               ← Per-user persistent audit files
│   ├── appointment-scheduler/    ← Slot booking with conflict detection
│   ├── call-tracker/             ← Per-call reports + daily stats
│   ├── sentiment-analysis/       ← Keyword sentiment scoring
│   ├── smart-escalation/         ← Auto-escalate to human when needed
│   ├── lead-capture/             ← Lead detection + storage
│   └── knowledge-base/           ← Wraps RAG engine
│
├── data/
│   ├── context.txt               ← Knowledge base (edit this for your firm)
│   ├── leads.json                ← Captured leads
│   ├── logs.json                 ← Raw conversation logs
│   ├── schedules.json            ← Appointments
│   ├── users/                    ← Per-user audit files (one .json each)
│   └── reports/                  ← Per-call reports (one .json each)
│
├── call.js                       ← Twilio outbound call trigger
├── package.json
└── .env.example
```

---

## Feature System

Every feature is a standalone folder inside `/features/`. The registry auto-discovers and loads them at startup.

### Feature Contract

Each `features/<name>/index.js` must export:

```js
module.exports = {
  id:          "my-feature",          // unique kebab-case
  name:        "My Feature",
  version:     "1.0.0",
  description: "One-line description",
  enabled:     true,
  handler:     async (ctx) => { ... } // returns a result object
};
```

### Adding a New Feature

1. Create `features/my-new-feature/index.js`
2. Export the contract above
3. Restart the server — it's auto-loaded

### Disabling a Feature

Set env var: `FEATURE_MY_NEW_FEATURE=false`

### Feature Count

```
GET /admin/features
```

Returns total, enabled count, and full list with versions.

---

## Features Included

| Feature | Description |
|---|---|
| `language-support` | Auto-detect English/Hindi. Caller can switch mid-call. |
| `user-audit` | Persistent per-user files: call history, language pref, notes, tags |
| `appointment-scheduler` | Slot booking with conflict detection and staff assignment |
| `call-tracker` | Per-call JSON reports + daily/weekly summaries |
| `sentiment-analysis` | Keyword sentiment: positive/neutral/negative + urgent flag |
| `smart-escalation` | Auto-escalates on frustration, legal topics, or RAG failure |
| `lead-capture` | Detects and saves leads with dedup by phone |
| `knowledge-base` | RAG retrieval over `data/context.txt` |

---

## Setup

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env
# Edit .env with your Twilio + Groq credentials

# 3. Start ngrok (for local dev)
ngrok http 3000

# 4. Set BASE_URL in .env to your ngrok URL

# 5. Run
npm run dev
```

---

## Twilio Webhook Configuration

In your Twilio phone number settings:
- **Voice → A call comes in:** `POST https://<your-url>/outbound/start`
- **Status Callback URL:** `POST https://<your-url>/outbound/status`

For outbound calls, trigger via:
```bash
curl -X POST http://localhost:3000/outbound/call-user \
  -H "Content-Type: application/json" \
  -d '{"phone": "+91xxxxxxxxxx"}'
```

---

## Admin API

All admin routes require header: `x-api-key: <ADMIN_API_KEY>`

| Method | Route | Description |
|---|---|---|
| GET | `/admin/features` | Feature registry status |
| GET | `/admin/reports/daily` | Today's call stats |
| GET | `/admin/reports/recent?limit=10` | Recent call reports |
| GET | `/admin/leads?status=new` | Lead list |
| PATCH | `/admin/leads/:id/status` | Update lead status |
| GET | `/admin/schedules` | All appointments |
| GET | `/admin/slots?date=2026-04-10` | Available slots |
| POST | `/admin/schedules/cancel` | Cancel appointment |
| GET | `/admin/user/:phone` | User audit file |

---

## Language Support

The agent auto-detects language switches mid-call:
- Caller says "Hindi" or "Hindi mein baat karo" → switches to Hindi
- Caller says "English" → switches to English
- Preference is saved to their user audit file for future calls

---

## Migrating to Supabase

All data is stored in JSON files under `/data/`. To migrate:

1. `features/user-audit/index.js` — replace `readAudit`/`writeAudit` with Supabase queries
2. `features/appointment-scheduler/index.js` — replace `readSchedules`/`writeSchedules`
3. `features/lead-capture/index.js` — replace `readLeads`/`writeLeads`
4. `features/call-tracker/index.js` — replace file writes with Supabase inserts
5. `src/utils/storage.js` — swap `readJSON`/`writeJSON` for Supabase client

Each feature is isolated — you can migrate one at a time.
