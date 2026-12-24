-- Files and photos in the chat composer (owner 2026-12-24). Every limit is a config row; services/api/src/attachments.ts
-- reads them on each request and GET /api/chat/limits hands the client-side ones to the composer.
insert into config (key, value) values
  ('chat.attachments_max', '4'),          -- attachments one message may carry
  -- Largest attachment, in MB of its base64 encoding (what the model API counts). Anthropic's vision page
  -- (https://platform.claude.com/docs/en/build-with-claude/vision, "Request limits", checked 2026-12-24): 10 MB per image
  -- base64-encoded on the Claude API, 5 MB on Amazon Bedrock. OpenRouter may route Claude through Bedrock, so the
  -- lower one. The same cap is used for PDFs (that page's own limit is 128 MB per request, 600 pages, 100 below a
  -- 1M-token context: https://platform.claude.com/docs/en/build-with-claude/pdf-support).
  ('chat.attachment_max_mb', '5'),
  -- Long edge the composer scales a photo down to before sending. The vision page: standard models 1,568 px
  -- (high-resolution models take up to 2,576 px, at more tokens per image).
  ('chat.image_max_px', '1568'),
  -- Characters of a text file (.txt, .csv, .md, .json) one attachment may carry: about 50k tokens.
  ('chat.text_attachment_max_chars', '200000'),
  -- How many of the newest user attachments the model sees in full; older ones become a one-line note in what is
  -- sent (the stored rows keep them). Browser screenshots are trimmed separately.
  ('chat.attachments_keep', '4'),
  -- Body cap of POST /api/chat in MB (every other route stays at 200 KB). Room for chat.attachments_max at
  -- chat.attachment_max_mb each, plus the message.
  ('chat.max_body_mb', '24'),
  -- Types accepted. The server can only build blocks for these (Anthropic image, PDF and plain text document
  -- blocks), so this list can narrow them, never widen them.
  ('chat.attachment_types', '["image/jpeg","image/png","image/gif","image/webp","application/pdf","text/plain","text/csv","text/markdown","application/json"]')
on conflict (key) do nothing;
