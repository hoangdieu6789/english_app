import { create } from "zustand";

export type SessionUser = {
  id: string;
  email: string;
  selfBand?: number | null; // the learner's own estimate (onboarding)
  targetBand?: number | null;
  lang?: string; // the learner's language saved on the server
  dailyGoal?: number; // recorded answers per day (5–50), lib/daily-goal.ts
  sampleVoice?: string; // Azure voice for sample sentences, lib/sample-voice.ts
  // owner | admin | teacher | learner (SUB-001). Only shows or hides the admin console: the API
  // checks the role itself on every admin request.
  role?: string;
};

type SessionState = {
  user: SessionUser | null;
  setUser: (user: SessionUser | null) => void;
};

export const useSessionStore = create<SessionState>((set) => ({
  user: null,
  setUser: (user) => set({ user }),
}));
