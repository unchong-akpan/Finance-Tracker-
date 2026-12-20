import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useChat } from '../../hooks/useAi';
import { useCreateTransaction, useDeleteTransaction } from '../../hooks/useTransactions';
import { useCreateBudget, useDeleteBudget } from '../../hooks/useBudgets';
import { useSpeech } from '../../hooks/useSpeech';
import { emitCommand } from '../../lib/commandBus';
import { formatCurrency, formatSigned } from '../../lib/format';

const STORAGE_KEY = 'ft_assistant_chat';
const MAX_STORED = 40;

// Actions the assistant may run straight away (harmless UI/session commands).
const IMMEDIATE_ACTIONS = new Set(['navigate', 'theme', 'clear_chat', 'stop_speaking']);
// Page-scoped actions routed to the Transactions page through the command bus.
const PAGE_ACTIONS = new Set(['export_csv', 'ai_review', 'ai_apply', 'filter']);
// Actions that change data — they always wait for the user's confirm button.
const CONFIRM_LABELS = {
  add_transaction: 'Add',
  add_budget: 'Create',
  delete_budget: 'Delete',
  delete_transaction: 'Delete',
  logout: 'Sign out',
};

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function monthLabel(ym) {
  const [year, month] = String(ym || '').split('-');
  const name = MONTH_NAMES[Number(month) - 1];
  return name ? `${name} ${year}` : String(ym || '');
}

const WELCOME = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Hi! I\'m your finance assistant. Tap the microphone and just talk — ask about your balance, spending or budgets, or tell me what to do, like "set a budget of 500 for food" or "show my food expenses". I\'ll answer out loud, and anything that changes your data asks you to confirm first.',
  suggestions: ['What’s my balance?', 'How much did I spend this month?', 'Am I over budget?'],
};

function loadMessages() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [WELCOME];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed : [WELCOME];
  } catch {
    return [WELCOME];
  }
}

function Icon({ path, className = 'w-5 h-5' }) {
  return (
    <svg
      className={className}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d={path} />
    </svg>
  );
}

const ICONS = {
  chat: 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z',
  mic: 'M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z',
  stop: 'M21 12a9 9 0 11-18 0 9 9 0 0118 0zM10 8v8m4-8v8',
  send: 'M12 19l9 2-9-18-9 18 9-2zm0 0v-8',
  close: 'M6 18L18 6M6 6l12 12',
  volume:
    'M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M5.636 5.636a9 9 0 000 12.728M3 3l18 18',
  volumeOn: 'M11 5L6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 010 7.08M19.07 4.93a10 10 0 010 14.14',
  repeat:
    'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15',
  trash:
    'M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16',
  plus: 'M12 4v16m8-8H4',
};

export default function VoiceAssistant() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState(loadMessages);
  const [input, setInput] = useState('');
  const [voiceOn, setVoiceOn] = useState(true);
  const [handsFree, setHandsFree] = useState(false);
  const [notice, setNotice] = useState('');
  const [workingId, setWorkingId] = useState(null);

  const chat = useChat();
  const createTransaction = useCreateTransaction();
  const deleteTransaction = useDeleteTransaction();
  const createBudget = useCreateBudget();
  const deleteBudget = useDeleteBudget();
  const speech = useSpeech();
  const navigate = useNavigate();

  const panelRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const messagesRef = useRef(messages);
  const voiceOnRef = useRef(voiceOn);
  const handsFreeRef = useRef(handsFree);
  const openRef = useRef(open);
  const micButtonRef = useRef(null);
  const listenRef = useRef(() => {});

  useEffect(() => {
    messagesRef.current = messages;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-MAX_STORED)));
    } catch {
      // storage full or unavailable — the chat still works in memory
    }
  }, [messages]);

  useEffect(() => {
    voiceOnRef.current = voiceOn;
  }, [voiceOn]);

  useEffect(() => {
    handsFreeRef.current = handsFree;
  }, [handsFree]);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // Keep the transcript pinned to the bottom and focus the field when opened.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, speech.interim, chat.isPending]);

  useEffect(() => {
    if (!open) return undefined;
    inputRef.current?.focus();
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        micButtonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // Stop any speech/listening when the panel closes.
  useEffect(() => {
    if (!open) {
      speech.stopListening();
      speech.stopSpeaking();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const speakReply = useCallback(
    (text) => {
      if (!voiceOnRef.current) return;
      speech.speak(text, {
        onEnd: () => {
          if (handsFreeRef.current && openRef.current && !chat.isPending) {
            listenRef.current();
          }
        },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [speech]
  );

  const clearChat = useCallback(() => {
    speech.stopListening();
    speech.stopSpeaking();
    setMessages([WELCOME]);
    setNotice('');
  }, [speech]);

  // Signing out clears the transcript too, so the next person on this browser
  // doesn't see the previous account's conversation.
  useEffect(() => {
    const onLogout = () => clearChat();
    window.addEventListener('ft:logout', onLogout);
    return () => window.removeEventListener('ft:logout', onLogout);
  }, [clearChat]);

  // Commands come back from the assistant as actions the app performs itself:
  // navigation, theme switching, clearing the transcript, staying quiet.
  const executeCommand = useCallback(
    (action) => {
      switch (action.type) {
        case 'navigate':
          if (action.to) navigate(action.to);
          break;
        case 'theme':
          window.dispatchEvent(new CustomEvent('ft:set-theme', { detail: { mode: action.mode } }));
          break;
        case 'clear_chat':
          clearChat();
          break;
        case 'stop_speaking':
          speech.stopSpeaking();
          speech.stopListening();
          break;
        default:
          break;
      }
    },
    [navigate, clearChat, speech]
  );

  // Page-scoped actions go to the Transactions page: navigate there, then hand
  // the command to the page (it runs immediately or when it finishes mounting).
  const runPageCommand = useCallback(
    (action) => {
      switch (action.type) {
        case 'export_csv':
          navigate('/transactions');
          emitCommand({ type: 'export_csv' });
          break;
        case 'ai_review':
          navigate('/transactions');
          emitCommand({ type: 'ai_review' });
          break;
        case 'ai_apply':
          navigate('/transactions');
          emitCommand({ type: 'ai_apply' });
          break;
        case 'filter':
          navigate('/transactions');
          emitCommand({ type: 'filter', query: action.query || {} });
          break;
        default:
          break;
      }
    },
    [navigate]
  );

  const handleSend = useCallback(
    (text) => {
      const message = (text || '').trim();
      if (!message || chat.isPending) return;

      setInput('');
      setNotice('');
      speech.stopListening();

      const history = messagesRef.current
        .slice(-10)
        .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));

      setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', content: message }]);

      chat.mutate(
        { message, history },
        {
          onSuccess: (data) => {
            setMessages((prev) => [
              ...prev,
              {
                id: `a-${Date.now()}`,
                role: 'assistant',
                content: data.reply,
                suggestions: data.suggestions,
                action: data.action || null,
              },
            ]);
            if (data.action) {
              if (IMMEDIATE_ACTIONS.has(data.action.type)) executeCommand(data.action);
              else if (PAGE_ACTIONS.has(data.action.type)) runPageCommand(data.action);
            }
            speakReply(data.reply);
          },
          onError: (error) => {
            const content =
              error?.response?.data?.error ||
              'Something went wrong while contacting the assistant. Please try again.';
            setMessages((prev) => [
              ...prev,
              { id: `e-${Date.now()}`, role: 'assistant', content, error: true },
            ]);
            speakReply("Sorry, I couldn't answer that.");
          },
        }
      );
    },
    [chat, executeCommand, runPageCommand, speakReply, speech]
  );

  const startListening = useCallback(() => {
    if (!speech.recognitionSupported) {
      setNotice('Voice input is not supported in this browser. Chrome or Edge work best.');
      return;
    }
    setNotice('');
    const started = speech.startListening({
      onFinal: (transcript) => handleSend(transcript),
      onError: (code) => {
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setNotice('Microphone access was blocked. Allow the microphone and try again.');
        } else if (code !== 'no-speech' && code !== 'aborted') {
          setNotice('I could not hear you clearly. Please try again.');
        }
      },
    });
    if (!started) setNotice('I could not start the microphone. Please try again.');
  }, [handleSend, speech]);

  useEffect(() => {
    listenRef.current = startListening;
  }, [startListening]);

  const toggleMic = useCallback(() => {
    if (speech.listening) {
      speech.stopListening();
      return;
    }
    startListening();
  }, [speech, startListening]);

  const finishAction = useCallback(
    (message, reply) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === message.id ? { ...m, action: null, confirmed: true } : m))
      );
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: reply,
          suggestions: ['What’s my balance?', 'Am I over budget?'],
        },
      ]);
      speakReply(reply);
    },
    [speakReply]
  );

  // Runs only after the user presses the confirm button in a chat bubble.
  const runConfirmedAction = useCallback(
    async (message) => {
      const action = message.action;
      if (!action || workingId) return;
      setNotice('');
      setWorkingId(message.id);
      try {
        if (action.type === 'add_transaction') {
          const transaction = action.transaction;
          const created = await createTransaction.mutateAsync(transaction);
          const amount = Number(created?.amount || transaction.amount);
          finishAction(
            message,
            `Done — I added ${transaction.type === 'income' ? '' : 'a '}${formatCurrency(amount)} ${
              transaction.type === 'income' ? 'income' : 'expense'
            } for ${transaction.category} on ${transaction.date}.`
          );
        } else if (action.type === 'add_budget') {
          const budget = action.budget;
          await createBudget.mutateAsync(budget);
          finishAction(
            message,
            `Done — I set a ${formatCurrency(budget.amount)} budget for ${budget.category} in ${monthLabel(budget.month)}.`
          );
        } else if (action.type === 'delete_budget') {
          const budget = action.budget;
          await deleteBudget.mutateAsync(budget.id);
          finishAction(
            message,
            `Done — I deleted your ${budget.category} budget for ${monthLabel(budget.month)}.`
          );
        } else if (action.type === 'delete_transaction') {
          const transaction = action.transaction;
          await deleteTransaction.mutateAsync(transaction.id);
          finishAction(
            message,
            `Done — I deleted the ${formatSigned(transaction.amount, transaction.type)} ${transaction.category} transaction from ${transaction.date}.`
          );
        } else if (action.type === 'logout') {
          setMessages((prev) =>
            prev.map((m) => (m.id === message.id ? { ...m, action: null, confirmed: true } : m))
          );
          window.dispatchEvent(new CustomEvent('ft:logout'));
        }
      } catch (error) {
        setNotice(
          error?.response?.data?.error || 'That action could not be completed. Please try again.'
        );
      } finally {
        setWorkingId(null);
      }
    },
    [workingId, createTransaction, createBudget, deleteBudget, deleteTransaction, finishAction]
  );

  const dismissAction = useCallback((message) => {
    setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, action: null } : m)));
  }, []);

  const suggestions = [...messages]
    .reverse()
    .find((m) => m.role === 'assistant' && m.suggestions)?.suggestions;

  const busy = chat.isPending;
  const confirmLabel = (message) =>
    message.action && !message.confirmed ? CONFIRM_LABELS[message.action.type] : null;

  return (
    <>
      {/* Floating launcher */}
      <button
        ref={micButtonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? 'Close finance assistant' : 'Open finance assistant'}
        aria-expanded={open}
        aria-controls="voice-assistant-panel"
        className={`fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-full px-4 py-3 shadow-lg transition ${
          open
            ? 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-600'
            : 'bg-indigo-600 text-white hover:bg-indigo-700'
        }`}
      >
        <Icon path={open ? ICONS.close : ICONS.chat} />
        <span className="hidden sm:inline text-sm font-medium">{open ? 'Close' : 'Ask AI'}</span>
      </button>

      {/* Chat panel */}
      {open && (
        <div
          id="voice-assistant-panel"
          ref={panelRef}
          role="dialog"
          aria-label="Finance assistant"
          className="fixed bottom-24 right-4 sm:right-6 z-50 flex flex-col w-[calc(100vw-2rem)] sm:w-96 h-[70vh] max-h-[560px] rounded-2xl shadow-2xl border bg-white dark:bg-gray-800 dark:border-gray-700 overflow-hidden"
        >
          <header className="flex items-center justify-between gap-2 px-4 py-3 border-b bg-indigo-50 dark:bg-gray-900/60 dark:border-gray-700">
            <div className="flex items-center gap-2 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-600 text-white shrink-0">
                <Icon path={ICONS.chat} className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
                  Finance Assistant
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                  {speech.listening
                    ? 'Listening…'
                    : busy
                      ? 'Thinking…'
                      : speech.speaking
                        ? 'Speaking…'
                        : 'Ask by voice or text'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setVoiceOn((v) => !v)}
                aria-pressed={voiceOn}
                aria-label={voiceOn ? 'Mute voice replies' : 'Enable voice replies'}
                title={voiceOn ? 'Voice replies on' : 'Voice replies off'}
                className={`p-1.5 rounded-md transition ${
                  voiceOn
                    ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-100 dark:bg-indigo-900/30'
                    : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'
                }`}
              >
                <Icon path={voiceOn ? ICONS.volumeOn : ICONS.volume} className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={clearChat}
                aria-label="Clear conversation"
                title="Clear conversation"
                className="p-1.5 rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition"
              >
                <Icon path={ICONS.trash} className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close assistant"
                className="p-1.5 rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition"
              >
                <Icon path={ICONS.close} className="w-4 h-4" />
              </button>
            </div>
          </header>

          <div
            ref={listRef}
            className="flex-1 overflow-y-auto px-4 py-3 space-y-3"
            aria-live="polite"
          >
            {messages.map((message) => {
              const isUser = message.role === 'user';
              return (
                <div
                  key={message.id}
                  className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed break-words ${
                      isUser
                        ? 'bg-indigo-600 text-white rounded-br-sm'
                        : message.error
                          ? 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-200 rounded-bl-sm'
                          : 'bg-gray-100 dark:bg-gray-700/70 text-gray-800 dark:text-gray-100 rounded-bl-sm'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{message.content}</p>

                    {confirmLabel(message) && (
                      <div className="flex gap-2 mt-2">
                        <button
                          type="button"
                          onClick={() => runConfirmedAction(message)}
                          disabled={workingId !== null}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
                        >
                          {workingId === message.id ? 'Working…' : confirmLabel(message)}
                        </button>
                        <button
                          type="button"
                          onClick={() => dismissAction(message)}
                          className="rounded-lg bg-gray-200 dark:bg-gray-600 px-2.5 py-1 text-xs font-medium text-gray-700 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-gray-500"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {busy && (
              <div className="flex justify-start">
                <div className="rounded-2xl rounded-bl-sm bg-gray-100 dark:bg-gray-700/70 px-4 py-3">
                  <span className="inline-flex gap-1">
                    <span
                      className="h-2 w-2 rounded-full bg-gray-400 animate-bounce"
                      style={{ animationDelay: '0ms' }}
                    />
                    <span
                      className="h-2 w-2 rounded-full bg-gray-400 animate-bounce"
                      style={{ animationDelay: '150ms' }}
                    />
                    <span
                      className="h-2 w-2 rounded-full bg-gray-400 animate-bounce"
                      style={{ animationDelay: '300ms' }}
                    />
                  </span>
                </div>
              </div>
            )}
          </div>

          {suggestions && suggestions.length > 0 && (
            <div className="px-4 pb-2 flex flex-wrap gap-1.5">
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => handleSend(suggestion)}
                  disabled={busy}
                  className="rounded-full border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-900/20 px-2.5 py-1 text-xs text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 disabled:opacity-50"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}

          {notice && (
            <p className="px-4 pb-1 text-xs text-amber-600 dark:text-amber-400" role="status">
              {notice}
            </p>
          )}

          <form
            onSubmit={(event) => {
              event.preventDefault();
              handleSend(input);
            }}
            className="flex items-center gap-2 px-3 py-3 border-t dark:border-gray-700"
          >
            {speech.recognitionSupported && (
              <button
                type="button"
                onClick={toggleMic}
                aria-label={speech.listening ? 'Stop listening' : 'Speak your question'}
                aria-pressed={speech.listening}
                className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition ${
                  speech.listening
                    ? 'bg-red-600 text-white animate-pulse'
                    : 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-300 hover:bg-indigo-200 dark:hover:bg-indigo-900/60'
                }`}
              >
                <Icon path={speech.listening ? ICONS.stop : ICONS.mic} className="w-5 h-5" />
              </button>
            )}

            <label htmlFor="assistant-input" className="sr-only">
              Ask the finance assistant
            </label>
            <input
              id="assistant-input"
              ref={inputRef}
              value={speech.listening && speech.interim ? speech.interim : input}
              onChange={(event) => setInput(event.target.value)}
              onFocus={() => speech.listening && speech.stopListening()}
              placeholder={
                speech.listening
                  ? 'Listening…'
                  : speech.recognitionSupported
                    ? 'Ask or tap the mic…'
                    : 'Ask about your money…'
              }
              autoComplete="off"
              className="flex-1 min-w-0 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />

            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Send message"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              <Icon path={ICONS.send} className="w-5 h-5" />
            </button>
          </form>

          <div className="flex items-center justify-between gap-2 px-3 pb-3">
            <button
              type="button"
              onClick={() => setHandsFree((v) => !v)}
              aria-pressed={handsFree}
              title="Keep listening after each answer"
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs transition ${
                handsFree
                  ? 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300'
                  : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700/60'
              }`}
            >
              <Icon path={ICONS.repeat} className="w-3.5 h-3.5" />
              Hands-free
            </button>
            {!speech.recognitionSupported && (
              <span className="text-xs text-gray-400 dark:text-gray-500">
                Voice input needs Chrome or Edge
              </span>
            )}
            {speech.recognitionSupported && !speech.speechSupported && (
              <span className="text-xs text-gray-400 dark:text-gray-500">
                Voice replies unavailable in this browser
              </span>
            )}
          </div>
        </div>
      )}
    </>
  );
}
