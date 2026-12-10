import pathlib, re
p = pathlib.Path("src/db/database.ts")
s = p.read_bytes().decode("utf-8")
s = s.replace('import schema from "./migrations/007_init.sql" with { type: "text" };', 'import schema from "./migrations/008_init.sql" with { type: "text" };')
s = s.replace("export const DB_VERSION = 7;", "export const DB_VERSION = 8;")
old = 'function migrateV6(db: Database) {\n  db.exec("ALTER TABLE notes ADD COLUMN position REAL;");\n}\n'
new = old + '''
// v8 keeps the pictures pasted into notes. A note body only points at /api/v1/notes/images/<sha256>, so the same
// picture is stored once. Sessions, notes and calculations are untouched.
function migrateV7(db: Database) {
  db.exec(`CREATE TABLE note_images (
  id TEXT PRIMARY KEY CHECK(length(id) = 64),
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
`);
}
'''
assert old in s
s = s.replace(old, new)
s = s.replace("if (current < 0 || current > 6) {", "if (current < 0 || current > 7) {")
# append migrateV7 after each migrateV6 call within chain, then add observed === 7 branch
s = s.replace("      migrateV6(db);\n      db.exec(`PRAGMA user_version = ${DB_VERSION}`);", "      migrateV6(db);\n      migrateV7(db);\n      db.exec(`PRAGMA user_version = ${DB_VERSION}`);")
old2 = "    } else {\n      checkVersion(db);\n    }\n  }).immediate();"
new2 = "    } else if (observed === 7) {\n      migrateV7(db);\n      db.exec(`PRAGMA user_version = ${DB_VERSION}`);\n    } else {\n      checkVersion(db);\n    }\n  }).immediate();"
assert old2 in s
s = s.replace(old2, new2)
p.write_bytes(s.encode("utf-8"))
print(s.count("migrateV7(db);"))
