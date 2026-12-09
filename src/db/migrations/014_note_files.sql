-- v14 lets a note hold an uploaded file. `file` is NULL for a Markdown note and JSON for a file note: a text file keeps
-- its content in body, a picture or PDF points at note_images by sha256.
ALTER TABLE notes ADD COLUMN file TEXT;
