export type Language = 'zh' | 'en';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

export function formatBytes(bytes: number, digits = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return `0 ${UNITS[0]}`;
  const index = Math.min(UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** index;
  return `${value.toFixed(index === 0 ? 0 : digits)} ${UNITS[index]}`;
}

export function formatSpeed(bytesPerSecond: number, digits = 1): string {
  return `${formatBytes(bytesPerSecond, digits)}/s`;
}

export function formatPercent(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatNumber(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatDate(value: string | number | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toISOString().slice(0, 10);
}

export function formatTime(ts: number): string {
  if (!Number.isFinite(ts)) return '—';
  return new Date(ts).toISOString().slice(11, 16);
}

export function formatDateTime(ts: number): string {
  if (!Number.isFinite(ts)) return '—';
  return `${formatDate(ts)} ${formatTime(ts)}`;
}

export function formatAge(ts: number, now: number, language: Language = 'zh'): string {
  const seconds = Math.max(0, Math.floor((now - ts) / 1000));
  if (seconds < 5) return language === 'zh' ? '刚刚' : 'just now';
  if (seconds < 60) return language === 'zh' ? `${seconds} 秒前` : `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return language === 'zh' ? `${minutes} 分钟前` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return language === 'zh' ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return language === 'zh' ? `${days} 天前` : `${days}d ago`;
}

export function formatUptime(bootTime: string | number | undefined, now: number, language: Language = 'zh'): string {
  const boot = Number(bootTime);
  if (!Number.isFinite(boot) || boot <= 0 || boot > now) return '—';
  const minutes = Math.max(0, Math.floor((now - boot) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (language === 'zh') {
    if (days > 0) return `${days} 天 ${hours} 小时`;
    if (hours > 0) return `${hours} 小时 ${mins} 分`;
    return `${mins} 分钟`;
  }
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function formatExpiry(expireDate: string, now: number, language: Language = 'zh'): string {
  if (!expireDate) return '—';
  const expiry = Date.parse(`${expireDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(expiry)) return '—';
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  const days = Math.ceil((expiry - today) / 86_400_000);
  if (days === 0) return language === 'zh' ? '今天到期' : 'expires today';
  if (days > 0) return language === 'zh' ? `${days} 天后到期` : `${days}d left`;
  return language === 'zh' ? `已到期 ${Math.abs(days)} 天` : `${Math.abs(days)}d overdue`;
}

export function formatTrafficLimit(limit: string, used: number, language: Language = 'zh'): string {
  if (!limit.trim()) return language === 'zh' ? '不限' : 'unlimited';
  const numeric = Number(limit);
  if (!Number.isFinite(numeric)) return limit;
  const total = numeric * 1024 ** 3;
  return `${formatBytes(used)} / ${formatBytes(total)}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function resolutionLabel(resolution: string, language: Language = 'zh'): string {
  if (resolution === 'raw') return language === 'zh' ? '原始采样' : 'raw samples';
  if (resolution === '1m') return language === 'zh' ? '1-minute averages' : '1 分钟平均值';
  if (resolution === '5m') return language === 'zh' ? '5-minute averages' : '5 分钟平均值';
  return language === 'zh' ? 'hourly averages' : '小时平均值';
}
