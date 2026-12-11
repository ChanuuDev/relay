-- v20 lets one chat use another model than its bot is set to. NULL follows the bot's own setting.
ALTER TABLE chat_threads ADD COLUMN model TEXT;
