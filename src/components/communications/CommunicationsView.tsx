import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Archive,
  Bell,
  CalendarDays,
  CheckCheck,
  Clock,
  Copy,
  History,
  Mail,
  Megaphone,
  Plus,
  Send,
  X,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  ANNOUNCEMENT_CATEGORIES,
  ANNOUNCEMENT_PRIORITIES,
  CALENDAR_CATEGORIES,
  CALENDAR_SCOPES,
  ROLE_CODES,
} from '../../../shared/schemas/communications.ts';
import { apiRequest, ApiClientError } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

interface CommunicationsViewProps {
  currentUser: AuthenticatedUser;
}

type TabKey = 'announcements' | 'calendar' | 'notifications' | 'delivery';

interface AnnouncementItem {
  id: string;
  title: string;
  content: string;
  category: string;
  priority: string;
  status: string;
  scheduled_for: string | null;
  published_at: string | null;
  expires_at: string | null;
  created_at: string;
  author_name: string | null;
  audiences: Array<{
    audienceType: string;
    roleCode: string | null;
    academicYearId: string | null;
    classId: string | null;
    sectionId: string | null;
  }>;
}

interface CalendarItem {
  id: string;
  title: string;
  description: string | null;
  category: string;
  start_at: string;
  end_at: string;
  is_all_day: boolean;
  location: string | null;
  audience_scope: string;
  source: string;
}

interface NotificationItem {
  id: string;
  notification_type: string;
  title: string;
  body: string;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

interface DeliveryLogItem {
  id: string;
  channel: string;
  recipient_address: string;
  status: string;
  provider_name: string | null;
  provider_response: string | null;
  created_at: string;
}

interface ProviderStatus {
  emailConfigured: boolean;
  smsConfigured: boolean;
}

interface HistoryEntry {
  id: string;
  action: string;
  notes: string | null;
  acted_at: string;
  acted_by_name: string | null;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function formatAudienceSummary(item: AnnouncementItem): string {
  if (!item.audiences || item.audiences.length === 0) return 'All school';
  return item.audiences
    .map((a) => {
      if (a.audienceType === 'all_school') return 'All school';
      if (a.audienceType === 'role' && a.roleCode) return `Role: ${a.roleCode}`;
      return a.audienceType.replace(/_/g, ' ');
    })
    .join(', ');
}

export function CommunicationsView({ currentUser }: CommunicationsViewProps) {
  const canReadComms = can(currentUser, 'communications.read');
  const canCreate = can(currentUser, 'communications.announcements.create');
  const canEdit = can(currentUser, 'communications.announcements.edit');
  const canPublish = can(currentUser, 'communications.announcements.publish');
  const canSchedule = can(currentUser, 'communications.announcements.schedule');
  const canArchive = can(currentUser, 'communications.announcements.archive');
  const canManageCalendar = can(currentUser, 'communications.calendar.manage');
  const canManageNotifications = can(currentUser, 'communications.notifications.manage');
  const canReadDelivery = can(currentUser, 'communications.delivery.read');
  const isAdminViewer = currentUser.role === 'admin' || currentUser.role === 'principal';

  const [tab, setTab] = useState<TabKey>(canReadComms ? 'announcements' : 'notifications');
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [calendarItems, setCalendarItems] = useState<CalendarItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [deliveryLogs, setDeliveryLogs] = useState<DeliveryLogItem[]>([]);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Announcement composer
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formContent, setFormContent] = useState('');
  const [formCategory, setFormCategory] = useState<(typeof ANNOUNCEMENT_CATEGORIES)[number]>('general');
  const [formPriority, setFormPriority] = useState<(typeof ANNOUNCEMENT_PRIORITIES)[number]>('normal');
  const [formAudienceType, setFormAudienceType] = useState<'all_school' | 'role'>('all_school');
  const [formRoleCode, setFormRoleCode] = useState<(typeof ROLE_CODES)[number]>('student');
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);

  // Schedule modal
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [scheduleDateTime, setScheduleDateTime] = useState('');

  // History modal
  const [historyTitle, setHistoryTitle] = useState<string | null>(null);
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);

  // Calendar event form
  const [eventFormOpen, setEventFormOpen] = useState(false);
  const [eventTitle, setEventTitle] = useState('');
  const [eventDescription, setEventDescription] = useState('');
  const [eventCategory, setEventCategory] = useState<(typeof CALENDAR_CATEGORIES)[number]>('event');
  const [eventScope, setEventScope] = useState<(typeof CALENDAR_SCOPES)[number]>('all_school');
  const [eventStart, setEventStart] = useState('');
  const [eventEnd, setEventEnd] = useState('');
  const [eventLocation, setEventLocation] = useState('');
  const [savingEvent, setSavingEvent] = useState(false);

  const loadNotifications = useCallback(async () => {
    const res = await apiRequest<{ unreadCount: number; items: NotificationItem[] }>(
      '/api/communications/notifications',
    );
    setNotifications(res.items);
    setUnreadCount(res.unreadCount);
  }, []);

  const loadActiveTab = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await loadNotifications();
      if (tab === 'announcements' && canReadComms) {
        const qs = new URLSearchParams();
        if (search.trim()) qs.set('search', search.trim());
        if (statusFilter && isAdminViewer) qs.set('status', statusFilter);
        const res = await apiRequest<{ items: AnnouncementItem[] }>(
          `/api/communications/announcements?${qs.toString()}`,
        );
        setAnnouncements(res.items);
        const prov = await apiRequest<ProviderStatus>('/api/communications/providers/status');
        setProviderStatus(prov);
      } else if (tab === 'calendar' && canReadComms) {
        const res = await apiRequest<{ items: CalendarItem[] }>('/api/communications/calendar');
        setCalendarItems(res.items);
      } else if (tab === 'delivery' && canReadDelivery) {
        const [logsRes, prov] = await Promise.all([
          apiRequest<{ items: DeliveryLogItem[] }>('/api/communications/delivery-logs'),
          apiRequest<ProviderStatus>('/api/communications/providers/status'),
        ]);
        setDeliveryLogs(logsRes.items);
        setProviderStatus(prov);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load communications data.');
    } finally {
      setLoading(false);
    }
  }, [tab, search, statusFilter, isAdminViewer, canReadComms, canReadDelivery, loadNotifications]);

  useEffect(() => {
    void loadActiveTab();
  }, [loadActiveTab]);

  function openNewAnnouncement() {
    setEditingId(null);
    setFormTitle('');
    setFormContent('');
    setFormCategory('general');
    setFormPriority('normal');
    setFormAudienceType('all_school');
    setFormRoleCode('student');
    setComposerOpen(true);
  }

  function openEditAnnouncement(item: AnnouncementItem) {
    setEditingId(item.id);
    setFormTitle(item.title);
    setFormContent(item.content);
    setFormCategory(item.category as (typeof ANNOUNCEMENT_CATEGORIES)[number]);
    setFormPriority(item.priority as (typeof ANNOUNCEMENT_PRIORITIES)[number]);
    const roleAud = item.audiences?.find((a) => a.audienceType === 'role' && a.roleCode);
    if (roleAud?.roleCode) {
      setFormAudienceType('role');
      setFormRoleCode(roleAud.roleCode as (typeof ROLE_CODES)[number]);
    } else {
      setFormAudienceType('all_school');
    }
    setComposerOpen(true);
  }

  async function handleSaveAnnouncement(e: FormEvent) {
    e.preventDefault();
    setSavingAnnouncement(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        title: formTitle.trim(),
        content: formContent.trim(),
        category: formCategory,
        priority: formPriority,
        audiences:
          formAudienceType === 'role'
            ? [{ audienceType: 'role', roleCode: formRoleCode }]
            : [{ audienceType: 'all_school' }],
      };
      if (editingId) {
        await apiRequest(`/api/communications/announcements/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: payload.title,
            content: payload.content,
            category: payload.category,
            priority: payload.priority,
          }),
        });
        setNotice('Draft announcement updated.');
      } else {
        await apiRequest('/api/communications/announcements', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice('Draft announcement created.');
      }
      setComposerOpen(false);
      await loadActiveTab();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save announcement.');
    } finally {
      setSavingAnnouncement(false);
    }
  }

  async function runAction(path: string, successMessage: string, body?: unknown) {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<Record<string, unknown>>(path, {
        method: 'POST',
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      if (typeof res?.providerResponse === 'string') {
        setNotice(`${successMessage} ${res.providerResponse}`);
      } else if (typeof res?.recipientCount === 'number') {
        setNotice(`${successMessage} In-app notifications created: ${res.recipientCount}.`);
      } else {
        setNotice(successMessage);
      }
      await loadActiveTab();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Action failed.');
    }
  }

  async function handleOpenHistory(item: AnnouncementItem) {
    setError(null);
    try {
      const res = await apiRequest<{ items: HistoryEntry[] }>(
        `/api/communications/announcements/${item.id}/history`,
      );
      setHistoryTitle(item.title);
      setHistoryEntries(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load publication history.');
    }
  }

  async function handleScheduleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!schedulingId || !scheduleDateTime) return;
    const iso = new Date(scheduleDateTime).toISOString();
    await runAction(
      `/api/communications/announcements/${schedulingId}/schedule`,
      'Announcement scheduled.',
      { scheduledFor: iso },
    );
    setSchedulingId(null);
    setScheduleDateTime('');
  }

  async function handleCreateEvent(e: FormEvent) {
    e.preventDefault();
    setSavingEvent(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/communications/calendar', {
        method: 'POST',
        body: JSON.stringify({
          title: eventTitle.trim(),
          description: eventDescription.trim() || null,
          category: eventCategory,
          audienceScope: eventScope,
          startAt: new Date(eventStart).toISOString(),
          endAt: new Date(eventEnd).toISOString(),
          location: eventLocation.trim() || null,
          isAllDay: false,
        }),
      });
      setEventFormOpen(false);
      setEventTitle('');
      setEventDescription('');
      setEventLocation('');
      setEventStart('');
      setEventEnd('');
      setNotice('Calendar event added.');
      await loadActiveTab();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create calendar event.');
    } finally {
      setSavingEvent(false);
    }
  }

  const tabs: Array<{ key: TabKey; label: string; icon: typeof Megaphone; show: boolean }> = [
    { key: 'announcements', label: 'Announcements', icon: Megaphone, show: canReadComms },
    { key: 'calendar', label: 'Academic calendar', icon: CalendarDays, show: canReadComms },
    {
      key: 'notifications',
      label: unreadCount > 0 ? `Inbox (${unreadCount})` : 'Inbox',
      icon: Bell,
      show: true,
    },
    { key: 'delivery', label: 'Delivery logs', icon: Mail, show: canReadDelivery },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Communication &amp; calendar
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Audience-scoped announcements, unified academic calendar, and in-app notifications.
          </p>
        </div>
        {tab === 'announcements' && canCreate && (
          <button
            type="button"
            onClick={openNewAnnouncement}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New announcement
          </button>
        )}
        {tab === 'calendar' && canManageCalendar && (
          <button
            type="button"
            onClick={() => setEventFormOpen((v) => !v)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add event
          </button>
        )}
        {tab === 'notifications' && unreadCount > 0 && (
          <button
            type="button"
            onClick={() =>
              void runAction('/api/communications/notifications/read-all', 'All notifications marked read.')
            }
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0"
          >
            <CheckCheck className="h-4 w-4" aria-hidden="true" />
            Mark all read
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="border-b border-slate-200 flex gap-6 overflow-x-auto">
        {tabs
          .filter((t) => t.show)
          .map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setTab(key);
                setError(null);
                setNotice(null);
              }}
              className={`pb-3 text-sm font-medium inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                tab === key
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
            </button>
          ))}
      </div>

      {error && (
        <div className="p-3.5 text-sm text-red-800 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {notice}
        </div>
      )}

      {/* Announcements Tab */}
      {tab === 'announcements' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search announcements by title or content"
              className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            {isAdminViewer && (
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="">All statuses</option>
                <option value="draft">Draft</option>
                <option value="scheduled">Scheduled</option>
                <option value="published">Published</option>
                <option value="archived">Archived</option>
              </select>
            )}
          </div>

          {providerStatus && (!providerStatus.emailConfigured || !providerStatus.smsConfigured) && canManageNotifications && (
            <p className="text-xs text-slate-600 bg-white border border-slate-200 rounded-md px-4 py-2.5">
              External messaging channels — Email:{' '}
              <span className="font-medium text-slate-900">
                {providerStatus.emailConfigured ? 'configured' : 'not configured (disabled)'}
              </span>
              {' · '}SMS:{' '}
              <span className="font-medium text-slate-900">
                {providerStatus.smsConfigured ? 'configured' : 'not configured (disabled)'}
              </span>
              . In-app notifications remain active on publish.
            </p>
          )}

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {loading ? (
              <p className="p-6 text-sm text-slate-500">Loading announcements…</p>
            ) : announcements.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No announcements match your view.</p>
            ) : (
              <div className="divide-y divide-slate-200">
                {announcements.map((item) => (
                  <article key={item.id} className="p-5 space-y-2">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <h3 className="text-sm font-semibold text-slate-900">{item.title}</h3>
                        <p className="text-xs text-slate-500">
                          <span className="capitalize">{item.status}</span> ·{' '}
                          <span className="capitalize">{item.category}</span> · Priority:{' '}
                          <span className="capitalize">{item.priority}</span> · Audience:{' '}
                          {formatAudienceSummary(item)}
                        </p>
                      </div>
                      <span className="font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                        {formatDateTime(item.published_at ?? item.scheduled_for ?? item.created_at)}
                      </span>
                    </div>

                    <p className="text-sm text-slate-700 whitespace-pre-wrap">{item.content}</p>

                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      {item.status === 'draft' && canEdit && (
                        <button
                          type="button"
                          onClick={() => openEditAnnouncement(item)}
                          className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                        >
                          Edit draft
                        </button>
                      )}
                      {(item.status === 'draft' || item.status === 'scheduled') && canPublish && (
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/communications/announcements/${item.id}/publish`,
                              'Announcement published.',
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded"
                        >
                          <Send className="h-3 w-3" aria-hidden="true" />
                          Publish now
                        </button>
                      )}
                      {item.status === 'draft' && canSchedule && (
                        <button
                          type="button"
                          onClick={() => setSchedulingId(item.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                        >
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          Schedule
                        </button>
                      )}
                      {item.status === 'scheduled' && canSchedule && (
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/communications/announcements/${item.id}/cancel-schedule`,
                              'Schedule cancelled; returned to draft.',
                            )
                          }
                          className="px-2.5 py-1 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded"
                        >
                          Cancel schedule
                        </button>
                      )}
                      {canCreate && (
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/communications/announcements/${item.id}/duplicate`,
                              'Announcement duplicated as draft.',
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                        >
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          Duplicate
                        </button>
                      )}
                      {canCreate && (
                        <button
                          type="button"
                          onClick={() => void handleOpenHistory(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                        >
                          <History className="h-3 w-3" aria-hidden="true" />
                          History
                        </button>
                      )}
                      {item.status === 'published' && canManageNotifications && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(
                                `/api/communications/announcements/${item.id}/dispatch`,
                                'Email dispatch recorded:',
                                { channel: 'email' },
                              )
                            }
                            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                          >
                            Dispatch email
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(
                                `/api/communications/announcements/${item.id}/dispatch`,
                                'SMS dispatch recorded:',
                                { channel: 'sms' },
                              )
                            }
                            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                          >
                            Dispatch SMS
                          </button>
                        </>
                      )}
                      {item.status !== 'archived' && canArchive && (
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/communications/announcements/${item.id}/archive`,
                              'Announcement archived.',
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-red-700 rounded"
                        >
                          <Archive className="h-3 w-3" aria-hidden="true" />
                          Archive
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Calendar Tab */}
      {tab === 'calendar' && (
        <div className="space-y-4">
          {eventFormOpen && canManageCalendar && (
            <form
              onSubmit={(e) => void handleCreateEvent(e)}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-slate-900">New calendar event</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <label className="block space-y-1 text-xs font-medium text-slate-700 md:col-span-2">
                  <span>Title</span>
                  <input
                    required
                    value={eventTitle}
                    onChange={(e) => setEventTitle(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Category</span>
                  <select
                    value={eventCategory}
                    onChange={(e) => setEventCategory(e.target.value as (typeof CALENDAR_CATEGORIES)[number])}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  >
                    {CALENDAR_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Audience scope</span>
                  <select
                    value={eventScope}
                    onChange={(e) => setEventScope(e.target.value as (typeof CALENDAR_SCOPES)[number])}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  >
                    {CALENDAR_SCOPES.map((s) => (
                      <option key={s} value={s}>
                        {s.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Start date &amp; time</span>
                  <input
                    type="datetime-local"
                    required
                    value={eventStart}
                    onChange={(e) => setEventStart(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>End date &amp; time</span>
                  <input
                    type="datetime-local"
                    required
                    value={eventEnd}
                    onChange={(e) => setEventEnd(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Location (optional)</span>
                  <input
                    value={eventLocation}
                    onChange={(e) => setEventLocation(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Description (optional)</span>
                  <input
                    value={eventDescription}
                    onChange={(e) => setEventDescription(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEventFormOpen(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEvent}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                >
                  {savingEvent ? 'Saving…' : 'Save event'}
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {loading ? (
              <p className="p-6 text-sm text-slate-500">Loading academic calendar…</p>
            ) : calendarItems.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No calendar entries found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50">
                      <th className="py-2.5 px-4 font-medium">Event</th>
                      <th className="py-2.5 px-4 font-medium">Category</th>
                      <th className="py-2.5 px-4 font-medium">Source</th>
                      <th className="py-2.5 px-4 font-medium">Start</th>
                      <th className="py-2.5 px-4 font-medium">End</th>
                      <th className="py-2.5 px-4 font-medium">Location</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {calendarItems.map((ev) => (
                      <tr key={`${ev.source}-${ev.id}`}>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900">{ev.title}</div>
                          {ev.description && (
                            <div className="text-xs text-slate-500">{ev.description}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-600">
                          {ev.category.replace(/_/g, ' ')}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-500">
                          {ev.source.replace(/_/g, ' ')}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600">
                          {formatDateTime(ev.start_at)}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600">
                          {formatDateTime(ev.end_at)}
                        </td>
                        <td className="py-3 px-4 text-slate-600">{ev.location ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Notifications Inbox */}
      {tab === 'notifications' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <p className="p-6 text-sm text-slate-500">Loading notifications…</p>
          ) : notifications.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">Your notification inbox is empty.</p>
          ) : (
            <div className="divide-y divide-slate-200">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-4 flex items-start justify-between gap-4 ${n.is_read ? 'bg-white' : 'bg-blue-50/40'}`}
                >
                  <div className="space-y-0.5 min-w-0">
                    <p className={`text-sm ${n.is_read ? 'text-slate-700' : 'font-semibold text-slate-900'}`}>
                      {n.title}
                    </p>
                    <p className="text-xs text-slate-600">{n.body}</p>
                    <p className="font-mono text-xs tabular-nums text-slate-400">
                      {formatDateTime(n.created_at)}
                    </p>
                  </div>
                  {!n.is_read && (
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(`/api/communications/notifications/${n.id}/read`, 'Marked as read.')
                      }
                      className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded whitespace-nowrap shrink-0"
                    >
                      Mark read
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Delivery Logs */}
      {tab === 'delivery' && canReadDelivery && (
        <div className="space-y-4">
          {providerStatus && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-xs text-slate-500">Email provider</p>
                <p className="font-medium text-slate-900 mt-0.5">
                  {providerStatus.emailConfigured ? 'Configured' : 'Not configured (delivery disabled)'}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">SMS provider</p>
                <p className="font-medium text-slate-900 mt-0.5">
                  {providerStatus.smsConfigured ? 'Configured' : 'Not configured (delivery disabled)'}
                </p>
              </div>
            </div>
          )}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {loading ? (
              <p className="p-6 text-sm text-slate-500">Loading delivery logs…</p>
            ) : deliveryLogs.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No external delivery attempts recorded.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50">
                      <th className="py-2.5 px-4 font-medium">Channel</th>
                      <th className="py-2.5 px-4 font-medium">Recipient</th>
                      <th className="py-2.5 px-4 font-medium">Status</th>
                      <th className="py-2.5 px-4 font-medium">Provider response</th>
                      <th className="py-2.5 px-4 font-medium">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {deliveryLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="py-2.5 px-4 uppercase text-xs font-medium text-slate-700">
                          {log.channel}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">{log.recipient_address}</td>
                        <td className="py-2.5 px-4 capitalize text-slate-700">{log.status}</td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">
                          {log.provider_response ?? '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-500">
                          {formatDateTime(log.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Composer Modal */}
      {composerOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">
                {editingId ? 'Edit draft announcement' : 'New announcement'}
              </h2>
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900"
                aria-label="Close"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveAnnouncement(e)} className="space-y-4">
              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Title</span>
                <input
                  required
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </label>
              <label className="block space-y-1 text-xs font-medium text-slate-700">
                <span>Content</span>
                <textarea
                  required
                  rows={4}
                  value={formContent}
                  onChange={(e) => setFormContent(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Category</span>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value as (typeof ANNOUNCEMENT_CATEGORIES)[number])}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  >
                    {ANNOUNCEMENT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-xs font-medium text-slate-700">
                  <span>Priority</span>
                  <select
                    value={formPriority}
                    onChange={(e) => setFormPriority(e.target.value as (typeof ANNOUNCEMENT_PRIORITIES)[number])}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  >
                    {ANNOUNCEMENT_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {!editingId && (
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1 text-xs font-medium text-slate-700">
                    <span>Audience</span>
                    <select
                      value={formAudienceType}
                      onChange={(e) => setFormAudienceType(e.target.value as 'all_school' | 'role')}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                    >
                      <option value="all_school">Entire school</option>
                      <option value="role">Specific role</option>
                    </select>
                  </label>
                  {formAudienceType === 'role' && (
                    <label className="block space-y-1 text-xs font-medium text-slate-700">
                      <span>Role</span>
                      <select
                        value={formRoleCode}
                        onChange={(e) => setFormRoleCode(e.target.value as (typeof ROLE_CODES)[number])}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      >
                        {ROLE_CODES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAnnouncement}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                >
                  {savingAnnouncement ? 'Saving…' : 'Save draft'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Schedule Modal */}
      {schedulingId && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleScheduleSubmit(e)}
            className="bg-white border border-slate-200 rounded-lg max-w-sm w-full p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900">Schedule publication</h2>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Publish date &amp; time</span>
              <input
                type="datetime-local"
                required
                value={scheduleDateTime}
                onChange={(e) => setScheduleDateTime(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setSchedulingId(null);
                  setScheduleDateTime('');
                }}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
              >
                Schedule
              </button>
            </div>
          </form>
        </div>
      )}

      {/* History Modal */}
      {historyTitle !== null && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 truncate">
                History · {historyTitle}
              </h2>
              <button
                type="button"
                onClick={() => setHistoryTitle(null)}
                className="p-1 text-slate-500 hover:text-slate-900"
                aria-label="Close"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {historyEntries.length === 0 ? (
              <p className="text-sm text-slate-500">No history entries recorded.</p>
            ) : (
              <ul className="divide-y divide-slate-200 text-sm max-h-80 overflow-y-auto">
                {historyEntries.map((h) => (
                  <li key={h.id} className="py-2.5 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium capitalize text-slate-900">
                        {h.action.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-slate-400">
                        {formatDateTime(h.acted_at)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {h.notes ?? '—'} {h.acted_by_name ? `(${h.acted_by_name})` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
