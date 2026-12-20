import { useState, useMemo, useRef, useEffect } from 'react';
import { format } from 'date-fns';
import { useQueryClient } from '@tanstack/react-query';
import {
  useTransactions,
  useCreateTransaction,
  useUpdateTransaction,
  useDeleteTransaction,
  transactionKeys,
} from '../hooks/useTransactions';
import { PageHeader } from '../components/layout/PageHeader';
import { TransactionForm } from '../components/transactions/TransactionForm';
import { TransactionFilters } from '../components/transactions/TransactionFilters';
import { TransactionTable } from '../components/transactions/TransactionTable';
import { ImportButton } from '../components/transactions/ImportButton';
import { AiInsights } from '../components/transactions/AiInsights';
import { ConfirmModal } from '../components/ui/Modal';
import { Pagination } from '../components/ui/Pagination';
import { useToast } from '../components/ui/Toast';
import { useAnalyzeTransactions, useApplyAiSuggestions } from '../hooks/useAi';
import { logActivity } from '../lib/activity';
import { formatSigned } from '../lib/format';
import { useCurrency } from '../lib/currency';
import { useAppCommand } from '../lib/commandBus';

const emptyForm = {
  type: 'expense',
  amount: '',
  category: 'Food & Dining',
  description: '',
  date: format(new Date(), 'yyyy-MM-dd'),
};

const emptyFilter = { q: '', type: '', category: '', start_date: '', end_date: '' };

export default function Transactions() {
  const toast = useToast();
  const { code: currency } = useCurrency();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [formData, setFormData] = useState(emptyForm);
  const [filter, setFilterState] = useState(emptyFilter);
  const [sort, setSortState] = useState({ key: 'date', direction: 'desc' });
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [aiResult, setAiResult] = useState(null);
  const [aiError, setAiError] = useState('');
  const queuedCommandRef = useRef(null);
  const analyzeAi = useAnalyzeTransactions();
  const applyAi = useApplyAiSuggestions();

  const setFilter = (updater) => {
    setFilterState(updater);
    setPage(1);
  };

  const setSort = (updater) => {
    setSortState(updater);
    setPage(1);
  };

  // API params (server-side filters)
  const params = {};
  if (filter.category) params.category = filter.category;
  if (filter.type) params.type = filter.type;
  if (filter.start_date) params.start_date = filter.start_date;
  if (filter.end_date) params.end_date = filter.end_date;

  const { data: rawList = [], isLoading, isError, refetch } = useTransactions(params);
  const createMutation = useCreateTransaction();
  const updateMutation = useUpdateTransaction();
  const deleteMutation = useDeleteTransaction();

  // Client-side: search on description + sort
  const filteredList = useMemo(() => {
    let result = rawList;

    if (filter.q) {
      const q = filter.q.toLowerCase();
      result = result.filter(
        (t) =>
          (t.description || '').toLowerCase().includes(q) || t.category.toLowerCase().includes(q)
      );
    }

    if (sort.key) {
      result = [...result].sort((a, b) => {
        let cmp = 0;
        if (sort.key === 'amount') {
          cmp = a.amount - b.amount;
        } else if (sort.key === 'date') {
          cmp = new Date(a.date) - new Date(b.date);
        } else {
          cmp = String(a[sort.key] || '').localeCompare(String(b[sort.key] || ''));
        }
        return sort.direction === 'asc' ? cmp : -cmp;
      });
    }

    return result;
  }, [rawList, filter.q, sort]);

  // Pagination
  const totalItems = filteredList.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);

  const list = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredList.slice(start, start + pageSize);
  }, [filteredList, safePage, pageSize]);

  const aiInsights = useMemo(() => {
    const map = {};
    (aiResult?.results || []).forEach((item) => {
      map[item.id] = item;
    });
    return map;
  }, [aiResult]);

  const runAiReview = async () => {
    setAiError('');
    try {
      const data = await analyzeAi.mutateAsync(filteredList);
      setAiResult(data);
    } catch (err) {
      setAiError(err.response?.data?.error || err.message || 'AI review failed.');
    }
  };

  const dismissAi = () => {
    setAiResult(null);
    setAiError('');
    analyzeAi.reset();
  };

  const applySuggestionList = async (result) => {
    if (!result) return;
    const updates = (result.results || [])
      .filter((item) => item.differs && item.confidence >= 0.65)
      .map((item) => ({ id: item.id, category: item.suggested_category }));

    if (!updates.length) {
      toast.info('No AI suggestions to apply.');
      return;
    }

    try {
      const response = await applyAi.mutateAsync(updates);
      const skipped = response.skipped || 0;
      toast.success(
        `AI updated ${response.updated} transaction${response.updated === 1 ? '' : 's'}.`
      );
      if (skipped > 0) {
        toast.info(`${skipped} suggestion${skipped === 1 ? '' : 's'} could not be applied.`);
      }
      logActivity({
        action: 'update',
        entity: 'transaction',
        label: `AI updated ${response.updated} transaction${response.updated === 1 ? '' : 's'}`,
        detail: 'Accepted AI category suggestions',
      });
      setAiResult(null);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not apply AI suggestions.');
    }
  };

  const applyAiSuggestions = () => applySuggestionList(aiResult);

  // Voice command "apply the AI suggestions": reuse the last review, or run
  // one first if the page hasn't been reviewed yet this visit.
  const runAiApply = async () => {
    let result = aiResult;
    if (!result) {
      setAiError('');
      try {
        result = await analyzeAi.mutateAsync(filteredList);
        setAiResult(result);
      } catch (err) {
        setAiError(err.response?.data?.error || err.message || 'AI review failed.');
        return;
      }
    }
    await applySuggestionList(result);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setFormData(emptyForm);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const payload = { ...formData, amount: parseFloat(formData.amount) };
    try {
      if (editingId) {
        await updateMutation.mutateAsync({ id: editingId, data: payload });
        logActivity({
          action: 'update',
          entity: 'transaction',
          label: `${formatSigned(payload.amount, payload.type, currency)} ${payload.category}`,
          detail: payload.description,
        });
        toast.success('Transaction updated');
      } else {
        await createMutation.mutateAsync(payload);
        logActivity({
          action: 'create',
          entity: 'transaction',
          label: `${formatSigned(payload.amount, payload.type, currency)} ${payload.category}`,
          detail: payload.description,
        });
        toast.success('Transaction added');
      }
      closeForm();
      setAiResult(null);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save transaction.');
    }
  };

  const handleEdit = (t) => {
    setAiResult(null);
    setEditingId(t.id);
    setFormData({
      type: t.type,
      amount: String(t.amount),
      category: t.category,
      description: t.description || '',
      date: t.date,
    });
    setShowForm(true);
  };

  const handleDeleteConfirm = () => {
    const id = confirmDelete;
    const t = rawList.find((x) => x.id === id);
    if (!t) return setConfirmDelete(null);
    setConfirmDelete(null);
    setAiResult(null);

    const previous = queryClient.getQueriesData({ queryKey: transactionKeys.all });
    queryClient.setQueriesData({ queryKey: transactionKeys.all }, (old) =>
      Array.isArray(old) ? old.filter((x) => x.id !== id) : old
    );
    if (editingId === id) closeForm();

    const label = `${formatSigned(t.amount, t.type, currency)} ${t.category}`;
    toast.undo({
      message: `Deleted ${label}`,
      duration: 5000,
      onUndo: () => {
        previous.forEach(([key, data]) => queryClient.setQueryData(key, data));
        logActivity({ action: 'undo', entity: 'transaction', label, detail: 'Delete cancelled' });
        toast.success('Delete undone');
      },
      onTimeout: async () => {
        try {
          await deleteMutation.mutateAsync(id);
          logActivity({ action: 'delete', entity: 'transaction', label, detail: t.description });
        } catch {
          previous.forEach(([key, data]) => queryClient.setQueryData(key, data));
          toast.error('Failed to delete transaction.');
        }
      },
    });
  };

  const exportCsv = () => {
    if (!filteredList.length) return;
    const escape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['date', 'type', 'category', 'description', 'amount'];
    const rows = filteredList.map((t) => [
      t.date,
      t.type,
      t.category,
      t.description,
      t.amount.toFixed(2),
    ]);
    const csv = [header, ...rows].map((r) => r.map(escape).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `transactions-${format(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Commands from the voice assistant (filter, AI review/apply, export CSV).
  // Filters apply immediately; data-backed commands wait below until the list
  // has loaded, since the assistant may have issued them from another page.
  useAppCommand((command) => {
    if (!command) return;
    if (command.type === 'filter') {
      const query = command.query || {};
      setFilterState({
        ...emptyFilter,
        category: query.category || '',
        type: query.type || '',
      });
      setPage(1);
      return;
    }
    if (isLoading) {
      queuedCommandRef.current = command;
      return;
    }
    if (command.type === 'ai_review') runAiReview();
    else if (command.type === 'ai_apply') runAiApply();
    else if (command.type === 'export_csv') exportCsv();
  });

  useEffect(() => {
    if (isLoading || !queuedCommandRef.current) return;
    const command = queuedCommandRef.current;
    queuedCommandRef.current = null;
    if (command.type === 'ai_review') runAiReview();
    else if (command.type === 'ai_apply') runAiApply();
    else if (command.type === 'export_csv') exportCsv();
    // Run once each time loading finishes, using the latest list/result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, filteredList]);

  return (
    <div className="space-y-6">
      <PageHeader title="Transactions">
        <button
          onClick={runAiReview}
          disabled={analyzeAi.isPending || !filteredList.length}
          className="border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-900/20 px-4 py-2 rounded-lg hover:bg-indigo-100 dark:hover:bg-indigo-900/40 transition disabled:opacity-50 disabled:cursor-not-allowed font-medium"
        >
          <span aria-hidden="true">✦</span> {analyzeAi.isPending ? 'Analysing…' : 'AI Review'}
        </button>
        <ImportButton
          onImported={() => queryClient.invalidateQueries({ queryKey: transactionKeys.all })}
        />
        <button
          onClick={exportCsv}
          disabled={!filteredList.length}
          className="border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 px-4 py-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Export CSV
        </button>
        <button
          onClick={() => (showForm ? closeForm() : setShowForm(true))}
          className="bg-indigo-600 text-white px-4 py-2 rounded-lg hover:bg-indigo-700 transition"
        >
          {showForm ? 'Cancel' : '+ Add Transaction'}
        </button>
      </PageHeader>

      <AiInsights
        result={aiResult}
        loading={analyzeAi.isPending}
        error={aiError}
        applying={applyAi.isPending}
        onApply={applyAiSuggestions}
        onDismiss={dismissAi}
        onRetry={runAiReview}
      />

      {showForm && (
        <TransactionForm
          formData={formData}
          setFormData={setFormData}
          onSubmit={handleSubmit}
          onCancel={closeForm}
          editingId={editingId}
          saving={createMutation.isPending || updateMutation.isPending}
        />
      )}

      <TransactionFilters filter={filter} setFilter={setFilter} />

      <TransactionTable
        list={list}
        loading={isLoading}
        error={isError}
        onRetry={refetch}
        onEdit={handleEdit}
        onDelete={(id) => setConfirmDelete(id)}
        sort={sort}
        onSort={setSort}
        aiInsights={aiInsights}
      />

      {!isLoading && !isError && totalItems > 0 && (
        <Pagination
          page={safePage}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setPage(1);
          }}
        />
      )}

      <ConfirmModal
        open={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        onConfirm={handleDeleteConfirm}
        title="Delete transaction?"
        message="It will be removed in 5 seconds — click Undo in the toast to cancel."
        confirmLabel="Delete"
      />
    </div>
  );
}
