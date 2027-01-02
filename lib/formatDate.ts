/**
 * Human dates (Reel 2): "Just now" / "Yesterday" / weekday, never a raw
 * "1/2/2027, 2:10:00 AM". Used by order history and chat timestamps.
 */
export function formatRelativeDate(input: string | number | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMinutes = Math.floor(diffMs / 60000);
  if (diffMinutes < 1) return 'Just now';
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24 && date.toDateString() === now.toDateString()) {
    return `Today, ${formatTime(date)}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return `Yesterday, ${formatTime(date)}`;
  }
  const diffDays = Math.floor(diffMs / 86400000);
  if (diffDays < 7) {
    return `${weekdayName(date)}, ${formatTime(date)}`;
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function weekdayName(date: Date): string {
  return date.toLocaleDateString('en-US', { weekday: 'long' });
}
