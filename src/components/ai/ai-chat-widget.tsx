'use client';

import * as React from 'react';
import { Bot, Loader2, MessageCircle, Plus, Send, Sparkles } from 'lucide-react';
import { useLocale } from 'next-intl';

import { useExpenseStore } from '@/hooks/use-expense-store';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type Conversation = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  last_message_at: string | null;
};

type Message = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
};

async function assistantRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/bff/ai${path}`, {
    ...init,
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail ?? body.error ?? body.message ?? `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function AiChatWidget() {
  const userPermissions = useExpenseStore((state) => state.userPermissions);
  // AI access is explicit; do not inherit the UI hook's broad ADMIN shortcut.
  const hasAiPermission = userPermissions['ai:chat'] === true || userPermissions['*'] === true;
  const locale = useLocale();
  const isDari = locale === 'fa' || locale === 'ps' || locale === 'prs';
  const [open, setOpen] = React.useState(false);
  const [conversations, setConversations] = React.useState<Conversation[]>([]);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<Message[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState('');
  const [providerReady] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement>(null);

  const copy = isDari
    ? {
        title: 'دستیار هوشمند یخشی‌لجر',
        description: 'پرسش از معلومات مجاز سیستم حسابداری',
        newChat: 'گفتگوی جدید',
        history: 'گفتگوهای قبلی',
        empty: 'یک گفتگو را انتخاب کنید یا گفتگوی جدید بسازید.',
        welcome: 'سلام! دستیار می‌تواند در مورد معلومات مجاز سیستم کمک کند.',
        placeholder: 'پرسش خود را بنویسید...',
        send: 'ارسال',
        close: 'بستن',
        unavailable: 'سرویس هوش مصنوعی هنوز تنظیم نشده است. تا زمان فعال‌سازی ارائه‌دهنده، پاسخ‌گویی غیرفعال است.',
        loadError: 'بارگیری گفتگوها ناکام شد.',
        newError: 'ساخت گفتگو ناکام شد.',
        noHistory: 'هنوز گفتگویی وجود ندارد.',
      }
    : {
        title: 'YakhshiLedger AI Assistant',
        description: 'Ask questions about ERP data you are permitted to access.',
        newChat: 'New chat',
        history: 'Recent conversations',
        empty: 'Choose a conversation or start a new one.',
        welcome: 'Hello! I can help answer questions about permitted ERP information.',
        placeholder: 'Ask a question...',
        send: 'Send',
        close: 'Close',
        unavailable: 'The AI provider is not configured yet. Messaging will be enabled when a provider is explicitly configured.',
        loadError: 'Could not load conversations.',
        newError: 'Could not create a conversation.',
        noHistory: 'No conversations yet.',
      };

  React.useEffect(() => {
    if (!open || !hasAiPermission) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    assistantRequest<Conversation[]>('/conversations')
      .then((rows) => {
        if (cancelled) return;
        setConversations(rows);
        setActiveId((current) => current && rows.some((row) => row.id === current) ? current : rows[0]?.id ?? null);
      })
      .catch(() => {
        if (!cancelled) setError(copy.loadError);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, hasAiPermission, copy.loadError]);

  React.useEffect(() => {
    if (!open || !activeId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    assistantRequest<Message[]>(`/conversations/${encodeURIComponent(activeId)}/messages`)
      .then((rows) => { if (!cancelled) setMessages(rows); })
      .catch(() => { if (!cancelled) setError(copy.loadError); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, activeId, copy.loadError]);

  React.useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const createConversation = async () => {
    setLoading(true);
    setError(null);
    try {
      const row = await assistantRequest<Conversation>('/conversations', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConversations((previous) => [row, ...previous.filter((item) => item.id !== row.id)]);
      setActiveId(row.id);
      setMessages([]);
    } catch {
      setError(copy.newError);
    } finally {
      setLoading(false);
    }
  };

  if (!hasAiPermission) return null;

  return (
    <>
      <Button
        type="button"
        size="icon"
        aria-label={copy.title}
        title={copy.title}
        onClick={() => setOpen(true)}
        className="fixed bottom-5 right-5 z-40 size-14 rounded-full shadow-xl"
      >
        <MessageCircle className="size-6" />
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton
          className="fixed !inset-auto !bottom-2 !right-2 !left-auto !top-auto flex !h-[calc(100dvh-1rem)] !w-[calc(100vw-1rem)] !translate-x-0 !translate-y-0 flex-col gap-0 overflow-hidden rounded-xl p-0 sm:!bottom-20 sm:!right-5 sm:!h-[min(680px,calc(100dvh-7rem))] sm:!w-[min(440px,calc(100vw-2rem))] sm:max-w-[440px]"
          dir={isDari ? 'rtl' : 'ltr'}
        >
          <DialogHeader className="border-b px-4 py-3 pr-12 text-start">
            <div className="flex items-center gap-2">
              <div className="rounded-lg bg-primary/10 p-2 text-primary"><Bot className="size-5" /></div>
              <div className="min-w-0">
                <DialogTitle className="text-sm">{copy.title}</DialogTitle>
                <DialogDescription className="text-xs">{copy.description}</DialogDescription>
              </div>
              <span className="ms-auto text-muted-foreground"><Sparkles className="size-4" /></span>
            </div>
          </DialogHeader>

          <div className="grid min-h-0 flex-1 grid-cols-[132px_minmax(0,1fr)]">
            <aside className="flex min-h-0 flex-col border-e bg-muted/20">
              <div className="p-2">
                <Button size="sm" className="w-full justify-start" onClick={createConversation} disabled={loading}>
                  <Plus className="size-4" /> {copy.newChat}
                </Button>
              </div>
              <div className="px-3 pb-1 text-[11px] font-medium text-muted-foreground">{copy.history}</div>
              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
                {conversations.length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">{copy.noHistory}</p>}
                {conversations.map((conversation) => (
                  <button
                    key={conversation.id}
                    type="button"
                    onClick={() => setActiveId(conversation.id)}
                    className={`w-full truncate rounded-md px-2 py-2 text-start text-xs hover:bg-accent ${activeId === conversation.id ? 'bg-accent font-medium' : ''}`}
                  >
                    {conversation.title}
                  </button>
                ))}
              </div>
            </aside>

            <section className="flex min-h-0 flex-col">
              <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
                {!activeId && <p className="mt-8 text-center text-xs text-muted-foreground">{copy.empty}</p>}
                {activeId && messages.length === 0 && !loading && (
                  <div className="mt-6 rounded-lg bg-muted/50 p-3 text-sm">{copy.welcome}</div>
                )}
                {messages.map((message) => (
                  <div key={message.id} className={`max-w-[92%] rounded-xl px-3 py-2 text-sm whitespace-pre-wrap ${message.role === 'user' ? 'ms-auto bg-primary text-primary-foreground' : 'me-auto bg-muted'}`}>
                    {message.content}
                  </div>
                ))}
                {loading && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" /> {isDari ? 'بارگیری...' : 'Loading...'}</div>}
              </div>

              {error && <p role="alert" className="px-3 pb-2 text-xs text-destructive">{error}</p>}
              <div className="border-t p-3">
                {!providerReady && <p className="mb-2 text-xs text-muted-foreground">{copy.unavailable}</p>}
                <div className="flex items-end gap-2">
                  <Textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={copy.placeholder}
                    rows={2}
                    disabled={!providerReady || !activeId}
                    className="min-h-16 resize-none text-sm"
                  />
                  <Button size="icon" disabled={!providerReady || !activeId || !draft.trim()} aria-label={copy.send}>
                    <Send className="size-4" />
                  </Button>
                </div>
              </div>
            </section>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
