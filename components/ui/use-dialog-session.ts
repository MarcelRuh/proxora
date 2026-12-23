"use client";

import { useState } from "react";

/**
 * Key for the stateful part of a dialog: changes on every opening and when the edited
 * subject changes while open. It stays the same on closing, so the content does not
 * reset during the close animation, and on refetches, so entered values are kept.
 */
export function useDialogSession(open: boolean, subjectId: string): number {
  const [session, setSession] = useState({ open, subjectId, key: 0 });
  if (open && (!session.open || session.subjectId !== subjectId)) {
    const next = { open, subjectId, key: session.key + 1 };
    setSession(next);
    return next.key;
  }
  if (!open && session.open) setSession({ ...session, open });
  return session.key;
}
