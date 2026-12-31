-- Relay 3.45: a space may have a picture. It is a small square WebP (base64) that the execution PC has already cropped and re-encoded.
-- NULL means the screen shows the first letter of the space's name instead.
ALTER TABLE "chat_spaces" ADD COLUMN "image" text;
