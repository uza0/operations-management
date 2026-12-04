'use client';

import { useRouter } from 'next/navigation';

export function UnmuteButton({ eventId, memberId, label }: { eventId: string; memberId: string; label: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="btn-secondary btn-sm"
      onClick={async () => {
        await fetch(`/api/chat/${eventId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'unmute', member: memberId }),
        }).catch(() => null);
        router.refresh();
      }}
    >
      {label}
    </button>
  );
}
