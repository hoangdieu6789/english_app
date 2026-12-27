"use client";

import type { AudioHTMLAttributes } from "react";
import { reloadAfterRenew } from "@/lib/stored-audio";

/** An <audio> of a stored file (/uploads/..., signed-in only): when it fails because the access
 * cookie expired, the session is renewed and the file loads again. */
export function StoredAudio({ onError, ...props }: AudioHTMLAttributes<HTMLAudioElement>) {
  return (
    <audio
      {...props}
      onError={(e) => {
        void reloadAfterRenew(e.currentTarget);
        onError?.(e);
      }}
    />
  );
}
