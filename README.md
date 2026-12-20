# Finance Tracker

A personal finance management app to track income, expenses, and budgets, with
a local AI assistant for category suggestions and unusual-spending detection.

**Live demo:** https://finance-tracker-ten-mu-44.vercel.app — create a free account (each account gets its own private data).

**60-second demo video:** [`docs/finance-tracker-demo.mp4`](docs/finance-tracker-demo.mp4) — the real app: dashboard, voice/text assistant, budget confirmation, ₦/$ switching and assistant-driven transaction filtering.

> This is a personal finance tracker. It does **not** hold, receive, or move
> real money.

## Features

- Dashboard with income/expense summary and balance
- Transaction management (add, filter, edit, delete, CSV import/export)
- AI category suggestions while adding/editing a transaction
- AI review of transaction categories
- Unusual-spending and duplicate detection
- Interactive voice assistant: ask by voice or text and hear the answer spoken
  back, dictate a transaction to log it, hands-free follow-up mode
- Monthly budget tracking with color-coded progress bars
- Spending charts (bar + doughnut)
- Dark mode toggle
- Currency display switch: Nigerian naira (₦ NGN) or US dollar ($ USD) —
  applied across the UI, activity labels and the assistant's spoken answers
- JWT authentication with per-user data isolation — each account has its own
  transactions, budgets, recurring rules and assistant context (always required
  in production; local dev stays open until the first account is created)
- Local SQLite storage (WAL mode)
- Lightweight Node + Python architecture, no paid AI API

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | React, Vite, Tailwind CSS, Chart.js, TanStack Query |
| Backend | Node.js, Express, `node:sqlite` |
| AI service | Python 3 standard library (keyword rules + Naive Bayes) |
| Database | libSQL via `@libsql/client` — SQLite file locally, [Turso](https://turso.tech) in production |

## Getting started

### 1. Install JavaScript dependencies

```powershell
npm run install-all
```

### 2. Run everything

```powershell
npm run dev:all
```

That starts:

- Frontend: http://localhost:5173
- Backend: http://localhost:5000
- AI service: http://127.0.0.1:5055

The AI service has **no Python dependencies** — `python server.py` is enough.

Or run pieces separately:

```powershell
npm run server   # backend only
npm run client   # frontend only
npm run ai       # AI service only
npm run dev      # backend + frontend, no AI
```

### Docker

```powershell
docker compose up --build
```

The compose file starts both the app (port 5000) and the AI service (port 5055).
The app connects to the AI service over the internal Docker network.

## AI features

### Suggest a category

Open **Add Transaction**, type a description (e.g. “Uber ride”), and click
**AI suggest**. The category is filled from a keyword + ML model, and the
confidence is shown. Nothing is saved until you submit the form.

### Review transaction categories

On the **Transactions** page, click **AI Review**. The panel shows:

- transactions whose category differs from the AI suggestion
- unusual spending based on robust per-category statistics
- possible duplicates

Review the suggestions, then click **Apply N suggestions**. The backend
validates each category against the transaction type before updating.

### Voice assistant

Open the **Ask AI** button at the bottom right of any page:

- **Talk** — tap the microphone and ask a question ("What's my balance?",
  "How much did I spend on food last month?", "Am I over budget?"). Speech is
  recognised in the browser with the Web Speech API and the reply is spoken
  back with `speechSynthesis`. Type instead if you prefer — both work.
- **Log a transaction by voice** — say "I spent twenty dollars on food" and the
  assistant proposes the entry; nothing is saved until you press **Add**.
- **Hands-free** — enable it and the assistant listens again right after each
  answer, so you can keep asking without touching the screen.
- **Voice commands** — control the app itself, not just the chat:
  *"open transactions"*, *"go to the budgets page"*, *"take me to the
  dashboard"*, *"switch to dark mode"*, *"clear the chat"*, *"stop talking"*.
  The assistant replies out loud and performs the action (navigation, theme
  switch, transcript reset, mute).
- **Tell the assistant what to do** — it operates the app for you:
  - Back up the filter: *"show my food expenses"*, *"show me income
    transactions"*, *"list all transactions"* — opens the Transactions page
    with filters applied.
  - Act on transactions: *"analyze my transactions"* / *"run an AI review"*
    runs the AI review, *"apply the AI suggestions"* accepts it (running the
    review first if needed), *"export my transactions to csv"* downloads the
    current list.
  - Budgets: *"set a budget of 500 for food"* (also *"5k"*, *"increase my food
    budget to 750"*), *"delete the food budget"*. If the amount or category is
    missing the assistant asks a follow-up question first.
  - Delete the most recent transaction: *"delete the last transaction"*.
  - Session: *"log out"*.
  - The assistant suggests a confirmation with **Add / Create / Delete /
    Sign out** in the chat bubble; nothing is written or deleted until you
    press it. Destructive proposals show exactly what will change (e.g. the
    most recent transaction or the budget amount).
- **Voice replies** can be muted from the panel header; the transcript is kept
  in the browser (last 40 messages).

Questions and commands share one sentence, so *"what is my budget for food?"*
answers the question while *"open the budget"* navigates.

The browser does the listening and speaking; the answer itself comes from
`POST /api/ai/chat`, which builds a financial context (totals, spending by
category, budgets, recent transactions) and passes it to the AI service.
Amounts are spoken in the currency chosen in the header (₦ or $).

### How it works

- Keyword rules handle clear merchants (“Netflix”, “Uber”, “electricity bill”).
- A small multinomial Naive Bayes model learns from seed examples plus your own
  labelled transactions.
- Anomaly detection uses median absolute deviation, falling back to a global
  baseline when a category has too little history.
- Everything runs locally; transaction text is not sent to a third-party AI
  provider.

More details: [`ai_service/README.md`](ai_service/README.md).

## Project structure

```text
finance-tracker/
├── backend/
│   ├── server.js
│   ├── models/database.js
│   ├── lib/categories.js
│   └── routes/
│       ├── transactions.js
│       ├── budgets.js
│       ├── stats.js
│       ├── recurring.js
│       ├── auth.js
│       └── ai.js
├── frontend/
│   └── src/
│       ├── api.js
│       ├── pages/
│       │   └── Transactions.jsx
│       ├── hooks/
│       │   ├── useAi.js
│       │   └── useSpeech.js
│       └── components/
│           ├── assistant/VoiceAssistant.jsx
│           └── transactions/
│               ├── AiInsights.jsx
│               ├── TransactionForm.jsx
│               └── TransactionTable.jsx
└── ai_service/
    ├── server.py
    ├── chat.py
    ├── categorizer.py
    ├── seed_data.py
    ├── test_categorizer.py
    ├── test_chat.py
    └── README.md
```

## API endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/health` | Health check |
| GET | `/api/transactions` | List transactions |
| POST | `/api/transactions` | Create transaction |
| PUT | `/api/transactions/:id` | Update transaction |
| DELETE | `/api/transactions/:id` | Delete transaction |
| POST | `/api/transactions/import` | Bulk CSV import |
| GET | `/api/budgets` | List budgets |
| POST | `/api/budgets` | Create/update budget |
| GET | `/api/stats/summary` | Income/expense summary |
| GET | `/api/stats/by-category` | Spending by category |
| GET | `/api/stats/monthly` | Monthly trends |
| GET | `/api/ai/status` | AI service status |
| POST | `/api/ai/suggest` | Suggest a category for one transaction |
| POST | `/api/ai/analyze` | Batch categorisation + anomaly detection |
| POST | `/api/ai/apply` | Apply accepted category suggestions |
| POST | `/api/ai/chat` | Conversational answer for the voice/text assistant |

## Environment

Backend (`backend/.env`, copy from `.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5000` | Backend port |
| `HOST` | `127.0.0.1` | Bind address |
| `CLIENT_URL` | `http://localhost:5173` | CORS origin |
| `API_TOKEN` | empty | Optional shared API token |
| `AI_SERVICE_URL` | `http://127.0.0.1:5055` | Python AI service |
| `JWT_SECRET` | generated/dev value | Auth token signing |
| `TURSO_DATABASE_URL` | empty (local `backend/finance.db`) | Hosted Turso/libSQL database URL — set in production so data persists |
| `TURSO_AUTH_TOKEN` | empty | Auth token for the Turso database |

## Tests

```powershell
# Backend API tests
cd backend
npm test

# Frontend lint + production build
cd ../frontend
npm run lint
npm run build

# AI service tests
cd ../ai_service
python -m unittest -v test_categorizer.py test_chat.py
```

## Notes and limitations

- The AI is intentionally a small local model. It improves as you correct
  categories, but it is not a financial adviser.
- Data is scoped per account (`user_id` on transactions, budgets and
  recurring rules; every query, the AI context and AI apply are limited to the
  signed-in user). Production deployments always require sign-in; locally the
  app stays open until the first account is registered, and that first account
  inherits any data created before accounts existed. Signing out on a shared
  browser clears the cached queries, chat transcript and activity history.
- Locally the app uses a SQLite file (`backend/finance.db`) through the
  `@libsql/client` driver. In production set `TURSO_DATABASE_URL` and
  `TURSO_AUTH_TOKEN` to a hosted Turso database: every function instance then
  reads/writes the same persistent data, so accounts and records survive
  deploys and cold starts. Without those variables on Vercel the backend falls
  back to an ephemeral `/tmp` copy of `backend/demo.db` (data resets on cold
  start).
- No real money movement or wallet functionality is included.
