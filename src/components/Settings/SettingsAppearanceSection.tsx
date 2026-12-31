import {
  ArrowDownToLine,
  MessageSquare,
  MoreHorizontal,
  Moon,
  RefreshCw,
  Sparkles,
  Sun,
  Type,
} from 'lucide-react';
import {
  DEFAULT_FONT_SCALE,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  type AppSettings,
  type AppTheme,
  type PushColorStyle,
  type ReaderDockSide,
  type ReadTitleStyle,
} from '../../store/useAppStore';
import { BoardUnreadIndicator } from '../Boards/BoardUnreadIndicator';
import { ToggleSwitch } from '../UI/ToggleSwitch';
import {
  ARTICLE_BODY_FONT_CLASS,
  ARTICLE_TITLE_FONT_CLASS,
  getPushContentColorClass,
  getPushTagColorClass,
  getPushUserIdColorClass,
  getReaderMobileDockClusterClass,
  LIST_META_FONT_CLASS,
  LIST_TITLE_FONT_CLASS,
  PUSH_OP_BADGE_CLASS,
  PUSH_TEXT_FONT_CLASS,
} from '../../lib/pushColorClasses';

export interface SettingsAppearanceSectionProps {
  settings: AppSettings;
  isTwoPane?: boolean;
  updateSettings: (patch: Partial<AppSettings>) => void;
}

export function SettingsAppearanceSection({
  settings,
  isTwoPane,
  updateSettings,
}: SettingsAppearanceSectionProps) {
  return (
    <>
        {/* Theme Selector */}
        <section>
          <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Moon className="h-3.5 w-3.5" />
            外觀主題
          </h3>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'dark', label: '深邃暗黑', desc: '護眼首選', icon: Moon },
                { id: 'oled', label: '純黑 OLED', desc: '極致省電', icon: Sparkles },
                { id: 'light', label: '清爽淺色', desc: '日間閱讀', icon: Sun },
              ] as Array<{ id: AppTheme; label: string; desc: string; icon: typeof Moon }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => updateSettings({ theme: t.id })}
                className={`flex flex-col items-start rounded-xl border px-2.5 py-2 text-left transition active:scale-[0.98] ${
                  settings.theme === t.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                }`}
              >
                <t.icon
                  className={`h-4 w-4 ${
                    settings.theme === t.id
                      ? 'text-[var(--accent-strong)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                />
                <span className="mt-1 text-xs font-bold">{t.label}</span>
                <span className="text-[0.625rem] text-[var(--text-muted)]">{t.desc}</span>
              </button>
            ))}
          </div>
          {/* Push Color Style & Mobile Reader Bottom Dock Handedness */}
          <div className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-[0.8125rem] font-semibold leading-snug">推文配色</div>
              <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                選擇現代樣式或經典 PTT BBS 原色（同步套用於推文配色與最愛看板未讀標記）
              </div>
            </div>
            <div
              role="group"
              aria-label="推文配色"
              data-testid="settings-push-color-style"
              className="mt-1.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
            >
              {(
                [
                  { id: 'modern', label: '現代' },
                  { id: 'classic', label: 'PTT 原色' },
                ] as Array<{ id: PushColorStyle; label: string }>
              ).map((opt) => {
                const active = settings.pushColorStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`settings-push-color-style-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => updateSettings({ pushColorStyle: opt.id })}
                    className={`min-h-[1.875rem] whitespace-nowrap rounded-lg px-2 py-1 transition active:scale-[0.98] ${
                      active
                        ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-2.5 border-t border-[var(--border-subtle)] pt-2.5">
              <div className="min-w-0">
                <div className="text-[0.8125rem] font-semibold leading-snug">底部操作按鈕位置</div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  調整手機、單欄與窄閱讀欄文章頁底部重整、跳轉與更多按鈕的慣用側
                  {isTwoPane === true ? '（寬雙欄會自動顯示桌面快捷列）' : ''}
                </div>
              </div>
              <div
                role="group"
                aria-label="底部操作按鈕位置"
                data-testid="settings-reader-dock-side"
                className="mt-1.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
              >
                {(
                  [
                    { id: 'left', label: '靠左（左手）' },
                    { id: 'right', label: '靠右（右手）' },
                  ] as Array<{ id: ReaderDockSide; label: string }>
                ).map((opt) => {
                  const active = settings.readerDockSide === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`settings-reader-dock-side-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => updateSettings({ readerDockSide: opt.id })}
                      className={`min-h-[1.875rem] whitespace-nowrap rounded-lg px-2 py-1 transition active:scale-[0.98] ${
                        active
                          ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Strictly non-interactive combined preview (board unread when enabled + push colors + mobile reader bottom dock) */}
            <div
              aria-hidden="true"
              data-testid="settings-reader-appearance-preview"
              className="pointer-events-none mt-2 select-none overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            >
              {settings.showBoardUnreadIndicator && (
                <div
                  data-testid="settings-board-unread-preview-row"
                  data-push-color-style={settings.pushColorStyle}
                  className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 text-xs"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-semibold text-[var(--text-primary)]">Gossiping</span>
                    <BoardUnreadIndicator
                      style={settings.pushColorStyle}
                      testId="settings-board-unread-preview"
                    />
                    <span className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                      最愛看板未讀標記
                    </span>
                  </span>
                  <span className="font-mono-num shrink-0 rounded bg-fuchsia-500/15 px-1.5 py-0.5 text-[0.6875rem] font-semibold text-fuchsia-400">
                    爆
                  </span>
                </div>
              )}
              <div
                data-testid="settings-push-color-preview"
                data-push-color-style={settings.pushColorStyle}
                className="space-y-1 px-2.5 py-1.5 text-xs leading-snug"
              >
                {(
                  [
                    { tag: '推', user: 'minptt', isOp: false, text: '好文推一個，版面很清爽！' },
                    { tag: '噓', user: 'critic', isOp: false, text: '先觀望一下再說' },
                    { tag: '→', user: 'author', isOp: true, text: '感謝大家回饋' },
                  ] as const
                ).map((row) => (
                  <div key={`${row.tag}-${row.user}`} className="flex items-center gap-1.5">
                    <span
                      className={`inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded px-0.5 text-[0.6875rem] font-bold leading-none ${getPushTagColorClass(row.tag, settings.pushColorStyle)}`}
                    >
                      {row.tag}
                    </span>
                    <span
                      className={`shrink-0 font-semibold ${getPushUserIdColorClass(settings.pushColorStyle, { isOp: row.isOp })}`}
                    >
                      {row.user}
                    </span>
                    {row.isOp && <span className={PUSH_OP_BADGE_CLASS}>原PO</span>}
                    <span className={`min-w-0 truncate ${getPushContentColorClass(settings.pushColorStyle)}`}>
                      {row.text}
                    </span>
                  </div>
                ))}
              </div>
              <div
                data-testid="settings-reader-dock-preview"
                data-dock-side={settings.readerDockSide}
                className="flex items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2 py-1.5"
              >
                <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-xs text-[var(--text-muted)]">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                  <span className="truncate">輸入推文…</span>
                </div>
                <div
                  data-testid="settings-reader-dock-actions-preview"
                  className={`flex shrink-0 items-center gap-0.5 text-[var(--text-secondary)] ${getReaderMobileDockClusterClass(settings.readerDockSide)}`}
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg">
                    <RefreshCw className="h-3.5 w-3.5" />
                  </span>
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg">
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                  </span>
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg">
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </span>
                </div>
              </div>
            </div>
          </div>
          {/* Read Article Title Contrast */}
          <div className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-[0.8125rem] font-semibold leading-snug">已讀文章標題區分</div>
              <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                看過的文章會自動變淡變細，可依主題調整對比明顯度（皆維持可讀對比）
              </div>
            </div>
            <div
              role="group"
              aria-label="已讀文章標題區分"
              data-testid="settings-read-title-style"
              className="mt-1.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
            >
              {(
                [
                  { id: 'distinct', label: '明顯' },
                  { id: 'subtle', label: '柔和' },
                ] as Array<{ id: ReadTitleStyle; label: string }>
              ).map((opt) => {
                const active = settings.readTitleStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`settings-read-title-style-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => updateSettings({ readTitleStyle: opt.id })}
                    className={`min-h-[1.875rem] whitespace-nowrap rounded-lg px-2 py-1 transition active:scale-[0.98] ${
                      active
                        ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 space-y-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs">
              <div className="truncate font-medium text-[var(--text-primary)]">
                未讀 · [閒聊] 這篇文章尚未點開閱讀
              </div>
              <div className="truncate font-normal text-[var(--text-read)]">
                已讀 · [閒聊] 這篇文章已經看過了
              </div>
            </div>
          </div>
        </section>

        {/* Font Size (Continuous Scale + Optional Article Override + Live Preview) */}
        <section className="space-y-2">
          <div>
            <h3 className="mb-0.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              <Type className="h-3.5 w-3.5" />
              介面與閱讀字體大小
            </h3>
            <p className="text-[0.6875rem] leading-snug text-[var(--text-muted)]">
              同步調整看板列表、文章列表與內文字體大小，並保留系統字體縮放設定
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div className="px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="settings-font-scale-input"
                  className="text-[0.8125rem] font-semibold leading-snug"
                >
                  整體字體縮放
                </label>
                <div className="flex items-center gap-2">
                  {settings.fontScale !== DEFAULT_FONT_SCALE && (
                    <button
                      type="button"
                      data-testid="settings-font-scale-reset"
                      onClick={() => updateSettings({ fontScale: DEFAULT_FONT_SCALE })}
                      className="rounded-md px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--accent-strong)] transition hover:bg-[var(--accent-soft)] active:scale-95"
                    >
                      重設
                    </button>
                  )}
                  <span
                    data-testid="settings-font-scale-value"
                    className="font-mono-num min-w-[3rem] text-right text-xs font-bold text-[var(--accent-strong)]"
                  >
                    {settings.fontScale}%
                  </span>
                </div>
              </div>
              <input
                id="settings-font-scale-input"
                type="range"
                min={FONT_SCALE_MIN}
                max={FONT_SCALE_MAX}
                step={FONT_SCALE_STEP}
                value={settings.fontScale}
                aria-label="整體字體縮放"
                aria-valuetext={`${settings.fontScale}%`}
                data-testid="settings-font-scale-slider"
                onChange={(e) => updateSettings({ fontScale: Number(e.target.value) })}
                className="mt-2 h-2 w-full cursor-pointer rounded-lg accent-[var(--accent)]"
              />
              <div className="font-mono-num mt-1 flex items-center justify-between text-[0.625rem] text-[var(--text-muted)]">
                <span>75%</span>
                <span>100%</span>
                <span>125%</span>
                <span>150%</span>
              </div>
            </div>

            <div
              onClick={() =>
                updateSettings({
                  articleFontScale:
                    settings.articleFontScale === null ? settings.fontScale : null,
                })
              }
              className="flex cursor-pointer items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  文章內文字體獨立調整
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  開啟後可單獨調整文章內文與推文字體大小
                </div>
              </div>
              <ToggleSwitch
                checked={settings.articleFontScale !== null}
                ariaLabel="文章內文字體獨立調整"
                testId="settings-article-font-scale-toggle"
                onChange={(next) =>
                  updateSettings({ articleFontScale: next ? settings.fontScale : null })
                }
              />
            </div>

            {settings.articleFontScale !== null && (
              <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/40 px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="settings-article-font-scale-input"
                    className="text-[0.8125rem] font-semibold leading-snug"
                  >
                    文章內文與推文字體
                  </label>
                  <div className="flex items-center gap-2">
                    {settings.articleFontScale !== DEFAULT_FONT_SCALE && (
                      <button
                        type="button"
                        data-testid="settings-article-font-scale-reset"
                        onClick={() => updateSettings({ articleFontScale: DEFAULT_FONT_SCALE })}
                        className="rounded-md px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--accent-strong)] transition hover:bg-[var(--accent-soft)] active:scale-95"
                      >
                        重設
                      </button>
                    )}
                    <span
                      data-testid="settings-article-font-scale-value"
                      className="font-mono-num min-w-[3rem] text-right text-xs font-bold text-[var(--accent-strong)]"
                    >
                      {settings.articleFontScale}%
                    </span>
                  </div>
                </div>
                <input
                  id="settings-article-font-scale-input"
                  type="range"
                  min={FONT_SCALE_MIN}
                  max={FONT_SCALE_MAX}
                  step={FONT_SCALE_STEP}
                  value={settings.articleFontScale}
                  aria-label="文章內文與推文字體"
                  aria-valuetext={`${settings.articleFontScale}%`}
                  data-testid="settings-article-font-scale-slider"
                  onChange={(e) => updateSettings({ articleFontScale: Number(e.target.value) })}
                  className="mt-2 h-2 w-full cursor-pointer rounded-lg accent-[var(--accent)]"
                />
                <div className="font-mono-num mt-1 flex items-center justify-between text-[0.625rem] text-[var(--text-muted)]">
                  <span>75%</span>
                  <span>100%</span>
                  <span>125%</span>
                  <span>150%</span>
                </div>
              </div>
            )}
            {/* Embedded Live Typography & Push Color Preview */}
            <div
              data-testid="settings-font-preview"
              className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5"
            >
              <div className="mb-1.5 text-[0.6875rem] font-semibold text-[var(--text-muted)]">
                即時預覽
              </div>
              <div className="pb-1.5">
                <div
                  data-testid="settings-preview-list-title"
                  className={`truncate ${LIST_TITLE_FONT_CLASS} font-medium leading-snug text-[var(--text-primary)]`}
                >
                  [情報] 即時字體大小預覽
                </div>
                <div
                  data-testid="settings-preview-list-meta"
                  className={`mt-0.5 flex items-center gap-1.5 ${LIST_META_FONT_CLASS} text-[var(--text-muted)]`}
                >
                  <span className="truncate font-medium text-[var(--text-secondary)]">MinPtt</span>
                  <span className="font-mono-num ml-auto shrink-0 text-right">12/28</span>
                </div>
              </div>
              <div className="border-t border-[var(--border-subtle)] pt-1.5">
                <div
                  data-testid="settings-preview-article-title"
                  className={`mb-1 truncate ${ARTICLE_TITLE_FONT_CLASS}`}
                >
                  文章標題會同步縮放
                </div>
                <p
                  data-testid="settings-preview-article-body"
                  className={`${ARTICLE_BODY_FONT_CLASS} text-[var(--text-primary)]`}
                >
                  文章內文會隨滑桿即時縮放，保留系統無障礙設定。
                </p>
                <div
                  data-testid="settings-preview-push-line"
                  data-push-color-style={settings.pushColorStyle}
                  className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs leading-snug"
                >
                  <span
                    className={`inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded px-0.5 text-[0.6875rem] font-bold leading-none ${getPushTagColorClass('推', settings.pushColorStyle)}`}
                  >
                    推
                  </span>
                  <span className={`font-semibold ${getPushUserIdColorClass(settings.pushColorStyle)}`}>
                    minptt
                  </span>
                  <span className={`${getPushContentColorClass(settings.pushColorStyle)} ${PUSH_TEXT_FONT_CLASS}`}>
                    推文配色也會同步預覽
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>
    </>
  );
}
