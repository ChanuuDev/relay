-- v15 ties a task to the work it was split from. `design` is the id of the design note (tasks that share it are one bundle),
-- `blueprint` the id of the blueprint the work came from, and `log_json` what agents did on it: started, noted, finished.
ALTER TABLE tasks ADD COLUMN design TEXT;
ALTER TABLE tasks ADD COLUMN blueprint TEXT;
ALTER TABLE tasks ADD COLUMN log_json TEXT NOT NULL DEFAULT '[]';
