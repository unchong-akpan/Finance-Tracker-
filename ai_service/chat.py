"""Conversational engine for the Finance Tracker assistant.

The assistant is intentionally LLM-free: it detects an intent from the
spoken transcript (or typed message), then builds a short, speakable answer
from the financial context that the Node backend computed out of the local
SQLite database. Nothing leaves the machine.

The module also proposes actions (logging a transaction) so the voice
assistant can be interactive instead of read-only.

Run the tests with:
    python -m unittest -v test_chat.py
"""

from __future__ import annotations

import re
from typing import Any

# --------------------------------------------------------------------------- #
# Vocabulary
# --------------------------------------------------------------------------- #

GREETINGS = (
    "hi",
    "hello",
    "hey",
    "yo",
    "hiya",
    "good morning",
    "good afternoon",
    "good evening",
    "howdy",
)

THANKS = ("thanks", "thank you", "thx", "thankyou", "appreciate it", "cheers")

HELP_WORDS = (
    "what can you do",
    "what do you do",
    "your commands",
    "your capabilities",
    "how do you work",
    "how does this work",
    "help me",
    " show me what",
)

ADVICE_WORDS = (
    "advice",
    "a tip",
    "some tips",
    "tips for",
    "how can i save",
    "how do i save",
    "save money",
    "saving money",
    "spend less",
    "cut back",
    "budget better",
    "improve my",
    "what should i do",
    "should i worry",
    "am i doing well",
    "how am i doing",
)

QUESTION_STARTS = (
    "how",
    "what",
    "when",
    "where",
    "why",
    "which",
    "who",
    "did",
    "do",
    "does",
    "is",
    "are",
    "was",
    "were",
    "can",
    "could",
    "would",
    "should",
)

INCOME_WORDS = (
    "income",
    "earn",
    "earned",
    "earnings",
    "salary",
    "wages",
    "paycheck",
    "pay day",
    "money in",
    "got paid",
    "received",
)

RECENT_WORDS = (
    "recent",
    "latest",
    "last few",
    "last transaction",
    "last purchase",
    "what did i buy",
    "what have i bought",
    "what did i purchase",
    "what have i spent lately",
    "my history",
)

TREND_WORDS = (
    "compare",
    "comparison",
    "versus",
    " vs ",
    "trend",
    "over time",
    "month by month",
    "month to month",
    "difference between",
    "how was",
    "how were",
    "change since",
    "better than",
    "worse than",
)

TOP_WORDS = (
    "top",
    "biggest",
    "largest",
    "highest",
    "most expensive",
    "where did my money go",
    "where is my money going",
    "breakdown",
    "which category",
    "main expense",
)

SPEND_WORDS = (
    "spend",
    "spent",
    "spending",
    "expenses",
    "expense",
    "outflow",
    "burn",
    "costs",
    "cost me",
)

BALANCE_WORDS = (
    "balance",
    "how much money",
    "money do i have",
    "how much do i have",
    "net worth",
    "in my account",
    "in the bank",
)

# Category aliases spoken by a human. Keys must be real category names.
CATEGORY_ALIASES: dict[str, tuple[str, ...]] = {
    "Food & Dining": (
        "food",
        "dining",
        "restaurant",
        "restaurants",
        "groceries",
        "grocery",
        "lunch",
        "dinner",
        "breakfast",
        "takeout",
        "eating out",
        "coffee",
        "snacks",
    ),
    "Transportation": (
        "transport",
        "transportation",
        "uber",
        "taxi",
        "bus",
        "train",
        "fuel",
        "petrol",
        "gas",
        "commute",
        "ride",
        "car",
    ),
    "Housing": ("housing", "rent", "mortgage", "apartment", "house", "landlord"),
    "Utilities": (
        "utilities",
        "utility",
        "electricity",
        "electric bill",
        "water bill",
        "internet",
        "wifi",
        "phone bill",
        "airtime",
        "data bundle",
        "gas bill",
    ),
    "Entertainment": (
        "entertainment",
        "movie",
        "movies",
        "cinema",
        "netflix",
        "music",
        "game",
        "games",
        "subscription",
        "subscriptions",
    ),
    "Shopping": ("shopping", "clothes", "clothing", "shoes", "electronics", "amazon"),
    "Healthcare": (
        "health",
        "healthcare",
        "doctor",
        "pharmacy",
        "medicine",
        "hospital",
        "checkup",
    ),
    "Education": ("education", "school", "tuition", "course", "books", "school fees"),
    "Savings": ("savings", "emergency fund", "investment", "investments"),
    "Income": ("income", "salary", "wages", "paycheck", "earnings"),
    "Other": ("other", "misc", "miscellaneous"),
}

DEFAULT_CATEGORIES = list(CATEGORY_ALIASES)

LOG_VERBS = (
    "spent",
    "spend",
    "paid",
    "pay",
    "bought",
    "buy",
    "cost",
    "deposited",
    "earned",
    "received",
    "withdraw",
    "transferred",
)

INCOME_LOG_VERBS = ("earned", "received", "deposited", "got paid", "sold")

DEFAULT_SUGGESTIONS = [
    "What's my balance?",
    "How much did I spend this month?",
    "Am I over budget?",
    "What did I buy recently?",
]

# --------------------------------------------------------------------------- #
# Formatting helpers
# --------------------------------------------------------------------------- #

MONTH_NAMES = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)


CURRENCY_SYMBOLS = {"USD": "$", "NGN": "₦"}


def money(value: Any, currency: str | None = "USD") -> str:
    """Format a number in the chosen display currency: $1,234.56 / ₦1,234.56."""
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        number = 0.0
    symbol = CURRENCY_SYMBOLS.get(str(currency or "USD").upper(), "$")
    return f"{symbol}{number:,.2f}"


def percent(part: Any, whole: Any) -> int:
    try:
        part_f = float(part or 0)
        whole_f = float(whole or 0)
    except (TypeError, ValueError):
        return 0
    if whole_f <= 0:
        return 0
    return round(100 * part_f / whole_f)


def month_label(ym: str) -> str:
    """Turns '2026-12' into 'December 2026'."""
    try:
        year, month = ym.split("-")
        return f"{MONTH_NAMES[int(month) - 1]} {year}"
    except (ValueError, IndexError):
        return ym


def _norm(message: str) -> str:
    text = (message or "").lower()
    text = re.sub(r"[^\w\s$.,?'-]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


# --------------------------------------------------------------------------- #
# Slot detection: category, period, amounts
# --------------------------------------------------------------------------- #


def detect_category(text: str, categories: list[str] | None = None) -> str | None:
    """Return the category the user talked about, longest alias wins."""
    known = list(categories or DEFAULT_CATEGORIES)
    best_name: str | None = None
    best_len = 0

    for name in known:
        aliases = list(CATEGORY_ALIASES.get(name, ())) + [name.lower()]
        for alias in aliases:
            if len(alias) <= best_len:
                continue
            if re.search(rf"\b{re.escape(alias)}\b", text):
                best_name = name
                best_len = len(alias)
    return best_name


def detect_period(text: str, context: dict | None = None) -> str | None:
    """Return 'all' | 'this_month' | 'last_month' | 'YYYY-MM' | None."""
    context = context or {}
    now_month = str((context.get("now") or {}).get("month") or "")

    if any(phrase in text for phrase in ("all time", "in total", "overall", "to date")) or re.search(
        r"\bever\b", text
    ):
        return "all"
    if any(phrase in text for phrase in ("this month", "current month", "so far this")):
        return "this_month"
    if any(phrase in text for phrase in ("last month", "previous month")):
        return "last_month"
    if "last week" in text or "this week" in text:
        return "this_month"

    for name in MONTH_NAMES:
        if re.search(rf"\b{name.lower()}\b", text):
            year_part = re.search(r"\b(20\d\d)\b", text)
            if year_part:
                return f"{year_part.group(1)}-{MONTH_NAMES.index(name) + 1:02d}"
            if now_month:
                now_year, now_m = now_month.split("-")
                if MONTH_NAMES.index(name) + 1 <= int(now_m):
                    return f"{now_year}-{MONTH_NAMES.index(name) + 1:02d}"
                return f"{int(now_year) - 1}-{MONTH_NAMES.index(name) + 1:02d}"
    return None


def _resolve_months(period: str | None, context: dict) -> list[str]:
    """Turn a period slot into the concrete YYYY-MM values it covers."""
    now_month = str((context.get("now") or {}).get("month") or "")
    if period in (None, "all"):
        return []
    if period == "this_month":
        return [now_month] if now_month else []
    if period == "last_month":
        if not now_month:
            return []
        year, month = now_month.split("-")
        prev = int(month) - 1
        if prev == 0:
            return [f"{int(year) - 1}-12"]
        return [f"{year}-{prev:02d}"]
    return [period]


def _scope(period: str | None, context: dict) -> dict:
    """Income/expenses/spending rows for the requested period."""
    totals = context.get("totals") or {}
    monthly = context.get("monthly") or []
    by_category = context.get("by_category") or {}
    months_map = by_category.get("months") or {}

    months = _resolve_months(period, context)

    if not months:  # all time
        return {
            "period": "all",
            "phrase": "overall",
            "currency": context.get("currency"),
            "income": totals.get("income", 0),
            "expenses": totals.get("expenses", 0),
            "balance": totals.get("balance", 0),
            "rows": by_category.get("all") or [],
        }

    ym = months[0]
    match = next((row for row in monthly if row.get("month") == ym), None) or {}
    label = month_label(ym) if ym else "that month"
    return {
        "period": ym,
        "phrase": f"in {label}",
        "label": label,
        "currency": context.get("currency"),
        "income": match.get("income", 0),
        "expenses": match.get("expenses", 0),
        "balance": float(match.get("income", 0) or 0) - float(match.get("expenses", 0) or 0),
        "rows": months_map.get(ym) or [],
    }


def _default_period_for(intent: str, period: str | None) -> str | None:
    if period is not None:
        return period
    if intent == "category_spending":
        return "this_month"
    return period


# --------------------------------------------------------------------------- #
# Intent detection
# --------------------------------------------------------------------------- #

LOG_RE = re.compile(
    r"\b(?:spent|spend|paid|pay|bought|buy|cost|deposited|earned|received|withdraw(?:ed)?|transferred)\b"
)
AMOUNT_RE = re.compile(r"\$?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:dollars|bucks|usd|naira|k)?", re.I)
AMOUNT_K_RE = re.compile(r"(\d+(?:\.\d+)?)\s*k\b", re.I)


def detect_intent(text: str, category: str | None, period: str | None) -> str:
    if any(word in text for word in HELP_WORDS) or text in ("help", "?"):
        return "help"
    if len(text.split()) <= 5 and any(re.match(rf"^{greeting}\b", text) for greeting in GREETINGS):
        return "greeting"
    if any(word in text for word in THANKS) and len(text.split()) <= 6:
        return "thanks"
    if category is None and any(word in text for word in BALANCE_WORDS):
        return "balance"
    if "budget" in text:
        return "budget"
    if any(word in text for word in ADVICE_WORDS):
        return "advice"
    if category is not None and any(word in text for word in SPEND_WORDS + ("on", "cost", "total")):
        return "category_spending"
    if any(word in text for word in TOP_WORDS):
        return "top_spending"
    if any(word in text for word in INCOME_WORDS):
        return "income"
    if any(word in text for word in RECENT_WORDS):
        return "recent"
    if any(word in text for word in SPEND_WORDS):
        return "spending"
    if any(word in text for word in TREND_WORDS):
        return "trend"
    if category is not None and period is not None:
        return "category_spending"
    if category is not None:
        return "category_spending"
    if any(word in text for word in BALANCE_WORDS):
        return "balance"
    return "fallback"


_QUESTION_START_RE = re.compile(r"^(?:" + "|".join(QUESTION_STARTS) + r")\b")


def _looks_like_log(text: str) -> bool:
    if "?" in text:
        return False
    if _QUESTION_START_RE.match(text):
        return False
    return bool(LOG_RE.search(text))


# --------------------------------------------------------------------------- #
# Reply builders
# --------------------------------------------------------------------------- #


def _no_data_reply() -> str:
    return (
        "You haven't recorded any transactions yet. Add one from the "
        "Transactions page, or tell me something like: I spent twelve dollars "
        "on food."
    )


def _reply_balance(scope: dict, context: dict) -> str:
    totals = context.get("totals") or {}
    count = totals.get("count", 0)
    cur = context.get("currency")
    if not count:
        return _no_data_reply()
    if scope["period"] == "all":
        return (
            f"Your balance is {money(scope['balance'], cur)}. You earned "
            f"{money(scope['income'], cur)} and spent {money(scope['expenses'], cur)} "
            f"across {count} transactions."
        )
    verb = "left over" if scope["balance"] >= 0 else "short"
    return (
        f"In {scope['label']} you earned {money(scope['income'], cur)} and spent "
        f"{money(scope['expenses'], cur)}, so you finished {money(abs(scope['balance']), cur)} {verb}."
    )


def _reply_income(scope: dict, context: dict) -> str:
    if not (context.get("totals") or {}).get("count"):
        return _no_data_reply()
    cur = context.get("currency")
    if scope["period"] == "all":
        return f"Your total income is {money(scope['income'], cur)}."
    return f"Your income {scope['phrase']} was {money(scope['income'], cur)}."


def _reply_spending(scope: dict) -> str:
    rows = scope["rows"]
    cur = scope.get("currency")
    if scope["period"] == "all" and not rows:
        return _no_data_reply()
    top = (
        f" Your biggest category was {rows[0]['category']} at {money(rows[0]['total'], cur)}."
        if rows
        else ""
    )
    if scope["period"] == "all":
        return f"You've spent {money(scope['expenses'], cur)} in total.{top}"
    return f"You spent {money(scope['expenses'], cur)} {scope['phrase']}.{top}"


def _reply_category(scope: dict, category: str, context: dict) -> str:
    if not (context.get("totals") or {}).get("count"):
        return _no_data_reply()
    rows = scope["rows"]
    cur = context.get("currency")
    match = next((row for row in rows if row.get("category") == category), None)
    amount = float((match or {}).get("total", 0) or 0)
    scope_word = "overall" if scope["period"] == "all" else f"{scope['phrase']}"

    if amount <= 0:
        return f"You haven't spent anything on {category} {scope_word}."

    share = percent(amount, scope["expenses"])
    share_text = f", that's {share}% of your spending" if share else ""
    return f"You spent {money(amount, cur)} on {category} {scope_word}{share_text}."


def _reply_budget(context: dict, category: str | None) -> str:
    budgets = context.get("budgets") or []
    cur = context.get("currency")
    if not budgets:
        return (
            "You have no budget set for this month yet. Create one on the "
            "Budgets page and I'll keep an eye on it for you."
        )

    if category:
        entry = next((b for b in budgets if b.get("category") == category), None)
        if not entry:
            return f"You don't have a budget for {category} this month. You can set one on the Budgets page."
        remaining = float(entry.get("remaining", 0) or 0)
        if remaining < 0:
            return (
                f"Your {category} budget is {money(entry.get('limit'), cur)}. You've spent "
                f"{money(entry.get('spent'), cur)}, which is {money(abs(remaining), cur)} over budget."
            )
        return (
            f"Your {category} budget is {money(entry.get('limit'), cur)}. You've spent "
            f"{money(entry.get('spent'), cur)}, leaving {money(remaining, cur)}."
        )

    used = sum(float(b.get("spent", 0) or 0) for b in budgets)
    limit = sum(float(b.get("limit", 0) or 0) for b in budgets)
    over = [b for b in budgets if float(b.get("remaining", 0) or 0) < 0]

    head = (
        f"You've used {money(used, cur)} of your {money(limit, cur)} budget this month, "
        f"leaving {money(max(limit - used, 0), cur)}."
    )
    if over:
        worst = sorted(over, key=lambda b: float(b.get("remaining", 0)))[0]
        head += (
            f" Careful, {worst['category']} is over by "
            f"{money(abs(float(worst.get('remaining', 0) or 0)), cur)}."
        )
    return head


def _reply_top(scope: dict) -> str:
    rows = scope["rows"]
    cur = scope.get("currency")
    if not rows:
        return _no_data_reply()
    first = rows[0]
    share = percent(first["total"], scope["expenses"])
    share_text = f", or {share}% of your spending" if share else ""
    head = (
        f"Your biggest category {scope['phrase']} was {first['category']} "
        f"at {money(first['total'], cur)}{share_text}."
    )
    if len(rows) > 1:
        head += f" Next was {rows[1]['category']} at {money(rows[1]['total'], cur)}."
    return head


def _reply_recent(context: dict) -> str:
    recent = context.get("recent") or []
    cur = context.get("currency")
    if not recent:
        return _no_data_reply()
    parts = []
    for row in recent[:3]:
        date = str(row.get("date") or "")[:10]
        description = str(row.get("description") or "").strip()
        what = f"{description} " if description else ""
        sign = "" if row.get("type") == "income" else "on "
        parts.append(
            f"{date}, {money(row.get('amount'), cur)} "
            f"{'earned from ' if row.get('type') == 'income' else sign}{what}{row.get('category')}"
        )
    return "Here are your latest transactions: " + ". ".join(parts) + "."


def _reply_trend(context: dict) -> str:
    monthly = context.get("monthly") or []
    cur = context.get("currency")
    if len(monthly) < 2:
        return "I need at least two months of data before I can compare trends."
    current = monthly[0]
    previous = monthly[1]
    diff = float(current.get("expenses", 0) or 0) - float(previous.get("expenses", 0) or 0)
    direction = "more" if diff > 0 else "less"
    return (
        f"You spent {money(current.get('expenses'), cur)} in {month_label(str(current.get('month')))}, "
        f"which is {money(abs(diff), cur)} {direction} than {month_label(str(previous.get('month')))}. "
        f"Your income that month was {money(current.get('income'), cur)}."
    )


def _reply_advice(context: dict) -> str:
    budgets = context.get("budgets") or []
    monthly = context.get("monthly") or []
    cur = context.get("currency")
    over = [b for b in budgets if float(b.get("remaining", 0) or 0) < 0]

    if over:
        worst = sorted(over, key=lambda b: float(b.get("remaining", 0)))[0]
        return (
            f"{worst['category']} is {money(abs(float(worst.get('remaining', 0) or 0)), cur)} over budget "
            f"this month. Cap it for the rest of the month and your other categories will be fine."
        )

    if monthly:
        latest = monthly[0]
        income = float(latest.get("income", 0) or 0)
        expenses = float(latest.get("expenses", 0) or 0)
        saved = income - expenses
        if income > 0:
            rate = percent(saved, income)
            if saved > 0:
                return (
                    f"You kept {money(saved, cur)} of your income last month, a {rate}% savings rate. "
                    f"Try pushing it a little higher and you'll build a cushion fast."
                )
            return (
                f"You spent {money(expenses, cur)} against {money(income, cur)} income last month, "
                f"so you went over by {money(abs(saved), cur)}. Look for one category to trim first."
            )

    return (
        "You're within budget right now. Keep logging transactions as they happen "
        "and I can spot unusual spending for you."
    )


def _reply_greeting(context: dict) -> str:
    count = (context.get("totals") or {}).get("count", 0)
    if not count:
        return "Hi! I'm your finance assistant. Add your first transaction and ask me anything about your money."
    return (
        "Hi! I'm your finance assistant. Ask me about your balance, spending, "
        "budgets or recent transactions."
    )


HELP_REPLY = (
    "I can tell you your balance, income and spending, spending by category, "
    "budget status, recent transactions and month to month trends. "
    "You can also tell me what to do: log a transaction, set or delete a budget, "
    "delete your last transaction, filter or export transactions, run an AI review, "
    "switch pages or themes, and sign out. "
    "For example: I spent twenty dollars on food, or set a budget of five hundred for food."
)


def _reply_fallback(context: dict) -> str:
    count = (context.get("totals") or {}).get("count", 0)
    if not count:
        return _no_data_reply()
    return (
        "I didn't quite catch that. Try asking me about your balance, your "
        "spending by category, your budget or your recent transactions."
    )


def _build_log_action(text: str, context: dict, categories: list[str]) -> dict | None:
    if not context.get("now") or not _looks_like_log(text):
        return None

    amount_match = AMOUNT_RE.search(text)
    if not amount_match:
        return None
    try:
        amount = float(amount_match.group(1).replace(",", ""))
    except ValueError:
        return None
    if amount <= 0:
        return None

    is_income = any(verb in text for verb in INCOME_LOG_VERBS)
    category = detect_category(text, categories)
    if category is None:
        category = "Income" if is_income else "Other"
    if is_income:
        category = "Income" if category in ("Other", "Savings") else category

    date = str((context.get("now") or {}).get("date") or "")
    if "yesterday" in text and date:
        try:
            year, month, day = (int(part) for part in date.split("-"))
            from datetime import date as date_type, timedelta

            previous = date_type(year, month, day) - timedelta(days=1)
            date = previous.isoformat()
        except ValueError:
            pass

    transaction = {
        "type": "income" if is_income else "expense",
        "amount": round(amount, 2),
        "category": category,
        "description": "",
        "date": date,
    }
    cur = context.get("currency")
    return {
        "type": "add_transaction",
        "transaction": transaction,
        "reply": (
            f"I can log that for you: {money(amount, cur)} "
            f"{'income' if is_income else 'expense'} on {category}, dated {date}. "
            "Press Add to confirm."
        ),
    }


# --------------------------------------------------------------------------- #
# App commands: navigation, theme and conversation control
# --------------------------------------------------------------------------- #

PAGES = {
    "dashboard": ("/", "Dashboard"),
    "home": ("/", "Dashboard"),
    "transactions": ("/transactions", "Transactions"),
    "transaction": ("/transactions", "Transactions"),
    "budgets": ("/budgets", "Budgets"),
    "budget": ("/budgets", "Budgets"),
    "recurring": ("/recurring", "Recurring"),
    "history": ("/history", "History"),
}

NAV_VERBS = (
    "go to",
    "open",
    "show me",
    "take me to",
    "switch to",
    "navigate to",
    "view",
    "bring up",
    "pull up",
    "let me see",
)

# A nav verb followed by one of these is a question, not a command
# ("open the budget for food", "view my spending last month").
NAV_BLOCKERS = {
    "how",
    "much",
    "many",
    "spend",
    "spent",
    "spending",
    "balance",
    "money",
    "cost",
    "costs",
    "for",
    "on",
    "about",
    "last",
    "this",
    "did",
    "do",
    "does",
    "is",
    "was",
    "were",
    "will",
    "can",
    "should",
    "would",
    "what",
    "when",
    "why",
}

COMMAND_SUGGESTIONS = [
    "Open transactions",
    "Switch to dark mode",
    "What's my balance?",
    "Am I over budget?",
]


def _detect_command(text: str) -> dict | None:
    """Map an imperative utterance to an in-app action."""
    if "?" in text:
        return None

    if re.search(r"\b(?:stop|be quiet|shut|silence)\b\s*(?:talking|speaking|listening|chatting)\b", text) or text in (
        "stop",
        "stop talking",
        "be quiet",
        "silence",
    ):
        return {"action": {"type": "stop_speaking"}, "reply": "Okay, I'll stop talking."}

    if re.search(r"\b(?:clear|reset|wipe)\s*(?:the\s*)?(?:chat|conversation)\b", text) or text in (
        "start over",
        "start again",
        "clear chat",
        "clear conversation",
    ):
        return {"action": {"type": "clear_chat"}, "reply": "Conversation cleared."}

    if re.search(r"\b(?:dark|light)\s+(?:mode|theme)\b", text):
        mode = "dark" if "dark" in text else "light"
        return {"action": {"type": "theme", "mode": mode}, "reply": f"Switching to {mode} mode."}
    if re.search(r"\b(?:toggle|switch|change|flip)\s+(?:the\s*)?(?:theme|mode)\b", text):
        return {"action": {"type": "theme", "mode": "toggle"}, "reply": "Switching themes."}

    for verb in NAV_VERBS:
        index = text.find(verb)
        if index < 0:
            continue
        rest = text[index + len(verb) :].strip()
        rest = re.sub(r"^(?:the|my|our|a|an|to)\s+", "", rest)
        words = rest.split()
        if not words or len(words) > 4:
            continue
        if NAV_BLOCKERS.intersection(words):
            continue
        for word in words[:3]:
            if word in PAGES:
                path, label = PAGES[word]
                return {
                    "action": {"type": "navigate", "to": path, "label": label},
                    "reply": f"Opening {label}.",
                }
    return None


# --------------------------------------------------------------------------- #
# App operations: the assistant drives the app on your behalf
#
# Every destructive operation comes back with an `action` the browser shows as
# a confirm button — nothing is written or deleted until the user presses it.
# --------------------------------------------------------------------------- #

SET_BUDGET_VERBS = (
    "set",
    "create",
    "make",
    "add",
    "increase",
    "raise",
    "lower",
    "reduce",
    "update",
    "change",
    "adjust",
)
FILTER_VERBS = ("show", "display", "list", "filter", "find", "give me", "see")
RECENT_MARKERS = ("recent", "latest", "last few", "last transaction", "most recent")
DELETE_VERBS = ("delete", "remove", "undo", "erase", "get rid of")


def _is_question(text: str) -> bool:
    # "can you delete the last transaction" is a polite request, not a question.
    if re.match(r"^(?:can|could|would|will)\s+you\b", text):
        return False
    if "?" in text or " how much" in f" {text}" or " how many" in f" {text}":
        return True
    return bool(_QUESTION_START_RE.match(text))


def _amount(text: str) -> float | None:
    """First money amount spoken in the text, with 5k meaning 5000."""
    k_match = AMOUNT_K_RE.search(text)
    if k_match:
        try:
            value = float(k_match.group(1)) * 1000
        except ValueError:
            return None
        return value if value > 0 else None

    match = AMOUNT_RE.search(text)
    if not match:
        return None
    try:
        value = float(match.group(1).replace(",", ""))
    except ValueError:
        return None
    return value if value > 0 else None


def _pending_budget_amount(history: list | None) -> float | None:
    """Amount from the user's previous turn, e.g. 'set a budget of 500' → 'food'.

    Only applies when the assistant's last reply asked which category the
    budget is for, so the pending amount doesn't leak into later messages.
    """
    turns = list(history or [])
    if not turns:
        return None
    last = turns[-1]
    if last.get("role") != "assistant":
        return None
    if "which category" not in str(last.get("content") or "").lower():
        return None
    for turn in reversed(turns):
        if turn.get("role") != "user":
            continue
        text = _norm(str(turn.get("content") or ""))
        return _amount(text) if "budget" in text else None
    return None


def _detect_operation(text: str, context: dict, category: str | None, history: list | None) -> dict | None:
    if _is_question(text):
        return None

    cur = context.get("currency")
    month = str((context.get("now") or {}).get("month") or "")
    words = set(text.split())

    # --- session ---------------------------------------------------------
    if re.search(r"\b(?:log|sign)\s*(?:me\s+)?out\b", text):
        return {
            "action": {"type": "logout"},
            "reply": "Press Sign out to end your session.",
            "intent": "command",
        }

    # --- data out --------------------------------------------------------
    if re.search(r"\b(?:export|download)\b", text) and re.search(
        r"\b(?:csv|transactions?|data|report|records?)\b", text
    ):
        return {
            "action": {"type": "export_csv"},
            "reply": "I'll export your transactions as a CSV file.",
            "intent": "command",
        }

    # --- AI review -------------------------------------------------------
    if re.search(r"\b(?:apply|accept|use)\b", text) and re.search(
        r"\b(?:suggestions?|recommendations?|ai)\b", text
    ):
        return {
            "action": {"type": "ai_apply"},
            "reply": "I'll apply the AI category suggestions.",
            "intent": "command",
        }

    if (
        re.search(r"\bai\b", text) and re.search(r"\b(?:review|analy[sz]e|check|scan|run)\b", text)
    ) or (
        re.search(r"\b(?:analy[sz]e|review|check|scan)\b", text)
        and re.search(r"\b(?:categories|transactions|spending|data)\b", text)
    ):
        return {
            "action": {"type": "ai_review"},
            "reply": "Running the AI review on your transactions.",
            "intent": "command",
        }

    # --- deleting --------------------------------------------------------
    if any(verb in text for verb in DELETE_VERBS) and "budget" in text:
        if category is None:
            return None
        return {
            "action": {"type": "delete_budget", "category": category, "month": month},
            "reply": (
                f"I can delete your {category} budget for {month_label(month)}. "
                "Press Delete to confirm."
            ),
            "intent": "command",
        }

    if (
        any(verb in text for verb in DELETE_VERBS)
        and any(marker in text for marker in ("last", "latest", "most recent"))
        and re.search(r"\b(?:transactions?|entries|records?|purchases?|expenses?)\b", text)
    ):
        return {
            "action": {"type": "delete_transaction"},
            "reply": "I can delete your most recent transaction. Press Delete to confirm.",
            "intent": "command",
        }

    # --- budgets ---------------------------------------------------------
    wants_budget = "budget" in text
    pending = _pending_budget_amount(history)
    if wants_budget or pending is not None:
        if any(verb in text for verb in DELETE_VERBS):
            return None

        amount = _amount(text)
        if amount is None and category is not None:
            amount = pending

        if amount is None:
            if wants_budget and words.intersection(SET_BUDGET_VERBS):
                return {
                    "action": None,
                    "reply": "How much should the budget be?",
                    "intent": "budget",
                    "suggestions": [],
                }
            return None

        if category is None:
            return {
                "action": None,
                "reply": "Which category should I set that budget for?",
                "intent": "budget",
                "suggestions": ["Food & Dining", "Transportation", "Housing", "Utilities"],
            }

        return {
            "action": {
                "type": "add_budget",
                "budget": {"category": category, "amount": round(amount, 2), "month": month},
            },
            "reply": (
                f"I can set a {money(amount, cur)} budget for {category} in "
                f"{month_label(month)}. Press Create to confirm."
            ),
            "intent": "command",
        }

    # --- filtering the list ---------------------------------------------
    if not any(re.search(rf"\b{re.escape(verb)}\b", text) for verb in FILTER_VERBS):
        return None
    if any(marker in text for marker in RECENT_MARKERS):
        return None

    wants_transactions = bool(re.search(r"\b(?:transactions?|entries|records?)\b", text))
    wants_income = bool(re.search(r"\bincome\b", text))
    wants_expense = bool(re.search(r"\b(?:expenses?|spending)\b", text))
    if category is None and not (wants_transactions or wants_income or wants_expense):
        return None

    query: dict = {}
    # "income" is also a category name — filter by type when the user means income.
    income_category_only = wants_income and category == "Income"
    if category and not income_category_only:
        query["category"] = category
    if wants_income:
        query["type"] = "income"
    elif wants_expense:
        query["type"] = "expense"

    label = (
        "income"
        if income_category_only
        else category or ("income" if wants_income else "expenses" if wants_expense else "transactions")
    )
    return {
        "action": {"type": "filter", "query": query},
        "reply": f"Showing {label} on the Transactions page.",
        "intent": "command",
    }


# --------------------------------------------------------------------------- #
# Public API
# --------------------------------------------------------------------------- #


def chat_reply(message: str, context: dict | None = None, history: list | None = None) -> dict:
    """Return a speakable answer (plus optional action) for one message."""
    context = context or {}
    history = history or []
    text = _norm(message)

    if not text:
        return {
            "reply": "I didn't hear anything. Ask me about your balance, spending or budgets.",
            "intent": "fallback",
            "suggestions": DEFAULT_SUGGESTIONS,
        }

    categories = list(context.get("categories") or DEFAULT_CATEGORIES)
    category = detect_category(text, categories)
    period = detect_period(text, context)
    has_context = "totals" in context

    # Follow-up like "what about food?" after "how much did I spend this month?"
    if category is not None and period is None and len(text.split()) <= 5:
        for turn in reversed(history):
            if turn.get("role") == "user":
                period = detect_period(_norm(str(turn.get("content") or "")), context)
                break

    intent = detect_intent(text, category, period)

    if intent in ("greeting", "thanks", "help"):
        action = None
        command = None
    else:
        operation = _detect_operation(text, context, category, history)
        if operation is not None:
            action = operation.get("action")
            return {
                "reply": operation["reply"],
                "intent": operation.get("intent") or "command",
                "action": action,
                "suggestions": operation.get("suggestions")
                if operation.get("suggestions") is not None
                else (COMMAND_SUGGESTIONS if action else []),
            }
        command = _detect_command(text)
        if command is not None:
            return {
                "reply": command["reply"],
                "intent": "command",
                "action": command["action"],
                "suggestions": COMMAND_SUGGESTIONS,
            }
        action = None if intent == "fallback" else _build_log_action(text, context, categories)
        if action is not None:
            intent = "log_transaction"

    scope_period = _default_period_for(intent, period)
    scope = _scope(scope_period, context)

    if intent == "log_transaction" and action:
        return {
            "reply": action["reply"],
            "intent": intent,
            "action": {"type": action["type"], "transaction": action["transaction"]},
            "suggestions": ["Cancel", "What's my balance?"],
        }

    if intent == "greeting":
        reply = _reply_greeting(context)
    elif intent == "thanks":
        reply = "You're welcome. Ask me anything else about your money."
    elif intent == "help":
        reply = HELP_REPLY
    elif not has_context and intent not in ("fallback",):
        reply = (
            "I don't have any financial data to work with yet. Start the backend "
            "and I will read your transactions, budgets and totals."
        )
    elif intent == "balance":
        reply = _reply_balance(scope, context)
    elif intent == "income":
        reply = _reply_income(scope, context)
    elif intent == "spending":
        reply = _reply_spending(scope)
    elif intent == "category_spending" and category:
        reply = _reply_category(scope, category, context)
    elif intent == "budget":
        reply = _reply_budget(context, category)
    elif intent == "top_spending":
        reply = _reply_top(scope)
    elif intent == "recent":
        reply = _reply_recent(context)
    elif intent == "trend":
        reply = _reply_trend(context)
    elif intent == "advice":
        reply = _reply_advice(context)
    else:
        reply = _reply_fallback(context)

    suggestions = {
        "balance": ["How much did I spend this month?", "What's my budget status?", "What did I buy recently?"],
        "budget": ["How much did I spend on food?", "Am I over budget anywhere?", "Give me some advice"],
        "category_spending": ["What's my balance?", "What's my budget for that category?", "How does this month compare?"],
        "spending": ["Where did my money go?", "How does this month compare?", "What's my balance?"],
        "recent": ["How much did I spend this month?", "What's my balance?", "Am I over budget?"],
        "advice": ["What's my balance?", "How much did I spend this month?", "Am I over budget?"],
    }.get(intent, DEFAULT_SUGGESTIONS)

    return {"reply": reply, "intent": intent, "suggestions": suggestions}
