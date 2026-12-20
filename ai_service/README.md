# Finance Tracker AI service

Local, CPU-only transaction categorisation, unusual-spending detection and a
conversational finance assistant that answers money questions out loud.
**No third-party packages, GPU, API key, or network access are required.**

## What it does

- **Category suggestions** for new/edited transactions using keyword rules plus
  a small multinomial Naive Bayes model trained on seed examples and your
  existing labelled transactions.
- **Category review** for the transactions list: flags rows whose current
  category differs from the model's suggestion.
- **Unusual spending** detection using robust z-scores (median/MAD), with a
  global fallback when a category has too little history.
- **Duplicate detection** for the same description + amount within two days.
- **Voice/text assistant** (`chat.py`): detects the intent behind a question
  (balance, spending by category, budget, recent transactions, trends, advice)
  and replies with a short, speakable sentence built from the financial context
  the backend sends along. It can also operate the app: propose logging a
  transaction or adding/deleting a budget, propose deleting the latest
  transaction, request CSV export, AI review/apply, transaction filters, and
  session/UI commands. Anything that changes data comes back as an `action`
  that the browser shows with a confirm button and only performs after the
  user presses it. The Node backend enriches the delete proposals with the
  actual record (latest transaction, budget row) before they reach the browser.

Everything is implemented with the Python standard library (`http.server`,
`json`, `math`, `statistics`).

## Run

```powershell
python server.py
```

Or from the project root:

```powershell
npm run ai
```

The service listens on <http://127.0.0.1:5055>. Keep it running while using the
Transactions page. The Node backend proxies requests through `/api/ai/*`.

If you prefer an isolated environment:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python server.py
```

No packages need to be installed inside the venv.

## Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/health` | Service/model status |
| POST | `/categorize-one` | Suggest a category for one transaction |
| POST | `/categorize` | Categorise a batch and detect anomalies |
| POST | `/chat` | Answer one assistant message from a financial context |

### `POST /categorize-one`

```json
{
  "type": "expense",
  "amount": 12.5,
  "description": "Starbucks coffee"
}
```

### `POST /categorize`

```json
{
  "transactions": [
    {
      "id": "abc",
      "type": "expense",
      "amount": 12.5,
      "description": "Starbucks coffee",
      "category": "Other",
      "date": "2026-10-01"
    }
  ]
}
```

### `POST /chat`

```json
{
  "message": "How much did I spend on food this month?",
  "history": [{ "role": "user", "content": "What is my balance?" }],
  "context": {
    "now": { "date": "2026-12-20", "month": "2026-12" },
    "totals": { "income": 5000, "expenses": 3000, "balance": 2000, "count": 42 },
    "by_category": { "all": [], "months": {} },
    "monthly": [],
    "budgets": [],
    "recent": [],
    "categories": []
  }
}
```

The response is `{ "reply", "intent", "suggestions" }` plus an optional
`action` when the user asks the assistant to do something: `add_transaction`
("I spent twenty dollars on food"), `add_budget`, `delete_budget`,
`delete_transaction`, `export_csv`, `ai_review`, `ai_apply`, `filter`,
`navigate`, `theme`, `clear_chat`, `stop_speaking` or `logout`. Actions that
modify data are proposals only — the browser confirms them with a button
before calling the regular API.

## Tests

```powershell
python -m unittest -v test_categorizer.py
python -m unittest -v test_chat.py
```

## Notes

- The model trains at request time; with a few hundred rows this is still fast
  on a laptop CPU.
- More corrected categories in the database = better suggestions.
- The AI only suggests; nothing is changed until you click **Apply**.
- Transaction descriptions are processed locally and never leave the machine.
- The Naive Bayes implementation lives in `categorizer.py`; keyword rules take
  priority for clear merchants (“Netflix”, “Uber”, “electricity bill”).
- The conversational engine lives in `chat.py`; it is deterministic and
  rule-based on purpose, so replies stay short enough to read aloud.
