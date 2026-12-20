"""Unit tests for the conversational assistant.

Run:
    python -m unittest -v test_chat.py
"""

import unittest

from chat import (
    chat_reply,
    detect_category,
    detect_period,
    money,
    month_label,
)

CONTEXT = {
    "now": {"date": "2026-12-20", "month": "2026-12", "label": "2026-12"},
    "totals": {"income": 5000, "expenses": 3000, "balance": 2000, "count": 42},
    "month": {"label": "2026-12", "income": 2500, "expenses": 1200, "balance": 1300},
    "by_category": {
        "all": [
            {"category": "Food & Dining", "total": 900},
            {"category": "Transportation", "total": 600},
        ],
        "months": {
            "2026-12": [
                {"category": "Food & Dining", "total": 400},
                {"category": "Transportation", "total": 200},
            ],
            "2026-11": [{"category": "Food & Dining", "total": 300}],
        },
    },
    "monthly": [
        {"month": "2026-12", "income": 2500, "expenses": 1200},
        {"month": "2026-11", "income": 2500, "expenses": 900},
    ],
    "budgets": [
        {"category": "Food & Dining", "limit": 500, "spent": 400, "remaining": 100}
    ],
    "recent": [
        {
            "type": "expense",
            "amount": 12.5,
            "category": "Transportation",
            "description": "Uber",
            "date": "2026-12-19",
        }
    ],
    "categories": [
        "Food & Dining",
        "Transportation",
        "Housing",
        "Utilities",
        "Other",
        "Income",
    ],
}


class FormattingTests(unittest.TestCase):
    def test_money(self):
        self.assertEqual(money(1234.5), "$1,234.50")
        self.assertEqual(money(None), "$0.00")

    def test_month_label(self):
        self.assertEqual(month_label("2026-12"), "December 2026")
        self.assertEqual(month_label("bogus"), "bogus")


class SlotDetectionTests(unittest.TestCase):
    def test_detect_category(self):
        self.assertEqual(detect_category("how much on food"), "Food & Dining")
        self.assertEqual(detect_category("my uber rides"), "Transportation")
        self.assertIsNone(detect_category("what is my balance"))

    def test_detect_period(self):
        self.assertEqual(detect_period("spend this month", CONTEXT), "this_month")
        self.assertEqual(detect_period("spend last month", CONTEXT), "last_month")
        self.assertEqual(detect_period("everything of all time", CONTEXT), "all")
        self.assertEqual(detect_period("how about november", CONTEXT), "2026-11")
        self.assertEqual(detect_period("tell me a joke", CONTEXT), None)


class ChatReplyTests(unittest.TestCase):
    def test_balance(self):
        result = chat_reply("What is my balance?", CONTEXT)
        self.assertEqual(result["intent"], "balance")
        self.assertIn("$2,000.00", result["reply"])
        self.assertIn("42", result["reply"])

    def test_greeting_help_thanks(self):
        self.assertEqual(chat_reply("hello", CONTEXT)["intent"], "greeting")
        self.assertEqual(chat_reply("thanks a lot", CONTEXT)["intent"], "thanks")
        help_result = chat_reply("what can you do?", CONTEXT)
        self.assertEqual(help_result["intent"], "help")
        self.assertIn("balance", help_result["reply"].lower())

    def test_category_spending_defaults_to_this_month(self):
        result = chat_reply("How much did I spend on food?", CONTEXT)
        self.assertEqual(result["intent"], "category_spending")
        self.assertIn("$400.00", result["reply"])
        self.assertIn("December 2026", result["reply"])

    def test_category_spending_for_last_month(self):
        result = chat_reply("how much on food last month", CONTEXT)
        self.assertIn("$300.00", result["reply"])

    def test_category_spending_all_time(self):
        result = chat_reply("how much have I ever spent on transportation", CONTEXT)
        self.assertIn("$600.00", result["reply"])

    def test_spending_total(self):
        result = chat_reply("how much have I spent", CONTEXT)
        self.assertEqual(result["intent"], "spending")
        self.assertIn("$3,000.00", result["reply"])

    def test_income(self):
        result = chat_reply("how much did I earn", CONTEXT)
        self.assertEqual(result["intent"], "income")
        self.assertIn("$5,000.00", result["reply"])

    def test_budget_overall_and_category(self):
        overall = chat_reply("how is my budget doing", CONTEXT)
        self.assertEqual(overall["intent"], "budget")
        self.assertIn("$500.00", overall["reply"])

        specific = chat_reply("what is my budget for food?", CONTEXT)
        self.assertEqual(specific["intent"], "budget")
        self.assertIn("Food & Dining", specific["reply"])
        self.assertIn("$100.00", specific["reply"])

    def test_top_category(self):
        result = chat_reply("where did my money go?", CONTEXT)
        self.assertEqual(result["intent"], "top_spending")
        self.assertIn("Food & Dining", result["reply"])

    def test_recent(self):
        result = chat_reply("what did I buy recently?", CONTEXT)
        self.assertEqual(result["intent"], "recent")
        self.assertIn("Uber", result["reply"])

    def test_trend(self):
        result = chat_reply("compare this month with last month", CONTEXT)
        self.assertEqual(result["intent"], "trend")
        self.assertIn("$300.00", result["reply"])  # 1200 - 900

    def test_advice(self):
        result = chat_reply("any tips for me?", CONTEXT)
        self.assertEqual(result["intent"], "advice")
        self.assertTrue(len(result["reply"]) > 20)

    def test_fallback_is_helpful(self):
        result = chat_reply("purple elephant giraffe", CONTEXT)
        self.assertEqual(result["intent"], "fallback")
        self.assertIn("balance", result["reply"].lower())

    def test_empty_context(self):
        result = chat_reply("What is my balance?", {})
        self.assertEqual(result["intent"], "balance")
        self.assertIn("financial data", result["reply"])

    def test_no_transactions(self):
        empty = {"totals": {"income": 0, "expenses": 0, "balance": 0, "count": 0}}
        result = chat_reply("how much did I spend on food", empty)
        self.assertIn("haven't recorded any transactions", result["reply"])

    def test_suggestions_always_returned(self):
        for message in ("hello", "what is my balance?", "purple elephant giraffe"):
            self.assertTrue(chat_reply(message, CONTEXT)["suggestions"])


class CurrencyTests(unittest.TestCase):
    def test_usd_is_the_default(self):
        self.assertEqual(money(1234.5), "$1,234.50")
        self.assertEqual(money(1234.5, "USD"), "$1,234.50")

    def test_ngn_formatting(self):
        self.assertEqual(money(1234.5, "NGN"), "₦1,234.50")
        self.assertEqual(money(0, "NGN"), "₦0.00")

    def test_reply_follows_context_currency(self):
        usd = chat_reply("What is my balance?", CONTEXT)
        self.assertIn("$2,000.00", usd["reply"])

        ngn = chat_reply("What is my balance?", dict(CONTEXT, currency="NGN"))
        self.assertIn("₦2,000.00", ngn["reply"])
        self.assertNotIn("$", ngn["reply"])

    def test_log_action_follows_context_currency(self):
        result = chat_reply("I spent 25 dollars on food", dict(CONTEXT, currency="NGN"))
        self.assertIn("₦25.00", result["reply"])

    def test_unknown_currency_falls_back_to_dollar(self):
        self.assertEqual(money(10, "EUR"), "$10.00")


class CommandTests(unittest.TestCase):
    def test_open_page(self):
        for phrase, path in (
            ("open transactions", "/transactions"),
            ("go to the budgets page", "/budgets"),
            ("show me my history", "/history"),
            ("take me to the dashboard", "/"),
            ("open recurring", "/recurring"),
        ):
            result = chat_reply(phrase, CONTEXT)
            self.assertEqual(result["intent"], "command", phrase)
            self.assertEqual(result["action"]["type"], "navigate")
            self.assertEqual(result["action"]["to"], path, phrase)

    def test_theme_commands(self):
        dark = chat_reply("switch to dark mode", CONTEXT)
        self.assertEqual(dark["action"], {"type": "theme", "mode": "dark"})
        self.assertIn("dark mode", dark["reply"].lower())

        light = chat_reply("light theme please", CONTEXT)
        self.assertEqual(light["action"]["mode"], "light")

        toggle = chat_reply("toggle the theme", CONTEXT)
        self.assertEqual(toggle["action"]["mode"], "toggle")

    def test_clear_and_quiet_commands(self):
        self.assertEqual(chat_reply("clear the chat", CONTEXT)["action"]["type"], "clear_chat")
        self.assertEqual(chat_reply("start over", CONTEXT)["action"]["type"], "clear_chat")
        self.assertEqual(chat_reply("stop talking", CONTEXT)["action"]["type"], "stop_speaking")

    def test_commands_are_not_confused_with_questions(self):
        # "budget" and "open" appear, but these are questions, not commands.
        question = chat_reply("what is my budget for food?", CONTEXT)
        self.assertNotEqual(question["intent"], "command")
        self.assertNotEqual(question.get("action", {}).get("type"), "navigate")

        balance = chat_reply("show me my balance", CONTEXT)
        self.assertEqual(balance["intent"], "balance")

        spend = chat_reply("open the budget for food", CONTEXT)
        self.assertEqual(spend["intent"], "budget")

    def test_commands_carry_suggestions(self):
        self.assertTrue(chat_reply("open transactions", CONTEXT)["suggestions"])


class OperationTests(unittest.TestCase):
    def test_set_budget(self):
        result = chat_reply("set a budget of 500 for food", CONTEXT)
        self.assertEqual(result["intent"], "command")
        self.assertEqual(
            result["action"],
            {
                "type": "add_budget",
                "budget": {"category": "Food & Dining", "amount": 500.0, "month": "2026-12"},
            },
        )
        self.assertIn("$500.00", result["reply"])
        self.assertIn("Press Create", result["reply"])
        self.assertTrue(result["suggestions"])

    def test_set_budget_follows_currency(self):
        result = chat_reply("set a budget of 500 for food", dict(CONTEXT, currency="NGN"))
        self.assertIn("₦500.00", result["reply"])

    def test_set_budget_understands_k_suffix(self):
        result = chat_reply("create a budget of 5k for transportation", CONTEXT)
        self.assertEqual(result["action"]["budget"]["amount"], 5000.0)
        self.assertEqual(result["action"]["budget"]["category"], "Transportation")

    def test_set_budget_asks_for_missing_amount_or_category(self):
        amount = chat_reply("set a budget for food", CONTEXT)
        self.assertIsNone(amount["action"])
        self.assertIn("How much", amount["reply"])

        category = chat_reply("set a budget of 500", CONTEXT)
        self.assertIsNone(category["action"])
        self.assertIn("Which category", category["reply"])
        self.assertTrue(category["suggestions"])

    def test_set_budget_follows_up_with_category(self):
        history = [
            {"role": "user", "content": "set a budget of 500"},
            {"role": "assistant", "content": "Which category should I set that budget for?"},
        ]
        result = chat_reply("food", CONTEXT, history)
        self.assertEqual(result["action"]["type"], "add_budget")
        self.assertEqual(result["action"]["budget"]["category"], "Food & Dining")
        self.assertEqual(result["action"]["budget"]["amount"], 500.0)

    def test_pending_budget_does_not_leak_into_later_messages(self):
        history = [
            {"role": "user", "content": "set a budget of 500 for food"},
            {
                "role": "assistant",
                "content": "I can set a $500.00 budget for Food & Dining in December 2026. Press Create to confirm.",
            },
        ]
        result = chat_reply("show my food expenses", CONTEXT, history)
        self.assertEqual(result["action"]["type"], "filter")

    def test_delete_budget(self):
        result = chat_reply("delete the food budget", CONTEXT)
        self.assertEqual(result["intent"], "command")
        self.assertEqual(result["action"]["type"], "delete_budget")
        self.assertEqual(result["action"]["category"], "Food & Dining")
        self.assertEqual(result["action"]["month"], "2026-12")
        self.assertIn("Press Delete", result["reply"])

    def test_delete_last_transaction(self):
        for phrase in (
            "delete the last transaction",
            "delete my latest expense",
            "can you delete the last transaction?",
        ):
            result = chat_reply(phrase, CONTEXT)
            self.assertEqual(result["action"]["type"], "delete_transaction", phrase)
            self.assertIn("Press Delete", result["reply"])

    def test_logout(self):
        for phrase in ("log out", "sign me out", "log me out please"):
            self.assertEqual(chat_reply(phrase, CONTEXT)["action"]["type"], "logout", phrase)

    def test_export_csv(self):
        for phrase in (
            "export my transactions to csv",
            "download a csv of my transactions",
            "export my data",
        ):
            self.assertEqual(chat_reply(phrase, CONTEXT)["action"]["type"], "export_csv", phrase)

    def test_ai_review_and_apply(self):
        for phrase in ("analyze my transactions", "run an ai review", "review my spending"):
            self.assertEqual(chat_reply(phrase, CONTEXT)["action"]["type"], "ai_review", phrase)
        for phrase in ("apply the ai suggestions", "accept the suggestions"):
            self.assertEqual(chat_reply(phrase, CONTEXT)["action"]["type"], "ai_apply", phrase)

    def test_filter_transactions(self):
        food = chat_reply("show my food expenses", CONTEXT)
        self.assertEqual(
            food["action"], {"type": "filter", "query": {"category": "Food & Dining", "type": "expense"}}
        )
        self.assertTrue(food["suggestions"])

        income = chat_reply("show me income transactions", CONTEXT)
        self.assertEqual(income["action"], {"type": "filter", "query": {"type": "income"}})

        everything = chat_reply("list all transactions", CONTEXT)
        self.assertEqual(everything["action"], {"type": "filter", "query": {}})

    def test_questions_are_not_operations(self):
        for phrase, intent in (
            ("what is my budget for food?", "budget"),
            ("show me my balance", "balance"),
            ("how much did I spend on food?", "category_spending"),
            ("show me how much i spent on food", "category_spending"),
            ("give me some advice", "advice"),
        ):
            result = chat_reply(phrase, CONTEXT)
            self.assertEqual(result["intent"], intent, phrase)
            self.assertNotIn("action", result)

    def test_help_mentions_operations(self):
        result = chat_reply("what can you do?", CONTEXT)
        self.assertIn("budget", result["reply"].lower())


class LoggingActionTests(unittest.TestCase):
    def test_proposes_expense(self):
        result = chat_reply("I spent 25 dollars on food", CONTEXT)
        self.assertEqual(result["intent"], "log_transaction")
        action = result["action"]
        self.assertEqual(action["type"], "add_transaction")
        self.assertEqual(action["transaction"]["type"], "expense")
        self.assertEqual(action["transaction"]["amount"], 25.0)
        self.assertEqual(action["transaction"]["category"], "Food & Dining")
        self.assertEqual(action["transaction"]["date"], "2026-12-20")

    def test_proposes_income(self):
        result = chat_reply("I earned 500 from salary", CONTEXT)
        self.assertEqual(result["action"]["transaction"]["type"], "income")
        self.assertEqual(result["action"]["transaction"]["amount"], 500.0)

    def test_yesterday_date(self):
        result = chat_reply("I spent 10 on transport yesterday", CONTEXT)
        self.assertEqual(result["action"]["transaction"]["date"], "2026-12-19")

    def test_questions_are_not_logged(self):
        for message in (
            "how much did I spend on food?",
            "what did I spend 25 dollars on?",
        ):
            result = chat_reply(message, CONTEXT)
            self.assertNotIn("action", result)


if __name__ == "__main__":
    unittest.main()
