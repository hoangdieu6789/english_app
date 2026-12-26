// bcrypt (the backend's password hash) uses at most 72 bytes, so the API refuses longer
// passwords on register and reset. The limit is in UTF-8 bytes, not characters: letters with
// Vietnamese accents take 2-3 bytes each, emoji 4.
export const MAX_PASSWORD_BYTES = 72;

/** The password's length in UTF-8 bytes. */
export function passwordBytes(password: string): number {
  return new TextEncoder().encode(password).length;
}

/** Whether the API would refuse this new password as too long. */
export function passwordTooLong(password: string): boolean {
  return passwordBytes(password) > MAX_PASSWORD_BYTES;
}
