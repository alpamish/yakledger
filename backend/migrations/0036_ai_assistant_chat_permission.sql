-- First-class AI Assistant access is opt-in. Do not grant it to roles by default;
-- administrators can assign the capability through the existing permission override flow.
INSERT INTO core.permission (code, module, description)
VALUES ('ai:chat', 'ai', 'Use the YakhshiLedger AI Assistant chat')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;