-- v19 lets one chat think harder or less hard than its bot is set to. NULL follows the bot's own setting.
ALTER TABLE chat_threads ADD COLUMN effort TEXT;
