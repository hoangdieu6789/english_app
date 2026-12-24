-- Sample voice: the Azure voice that reads model answers, chunks and "Listen slowly" for
-- this learner. NULL = the default voice (en-US-AvaMultilingualNeural). The list must match
-- service.SampleVoices.
BEGIN;
ALTER TABLE users ADD COLUMN sample_voice TEXT NULL
  CONSTRAINT users_sample_voice_check CHECK (sample_voice IN (
    'en-US-AvaMultilingualNeural', 'en-US-AndrewMultilingualNeural', 'en-GB-SoniaNeural', 'en-GB-RyanNeural'));
COMMIT;
