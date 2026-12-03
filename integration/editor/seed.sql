-- Migration-side SQLite snippet: run after upstream migrations, once the
-- integrator has reserved the editor name. Do not replace an unrelated app.
-- No fixed numeric primary key, owner credential, or godmode grant.
INSERT INTO apps (uid, name, title, description, index_url,
                  approved_for_listing, approved_for_opening_items)
SELECT 'app-bdfc3bd7-2216-4881-b9e1-3b982a200063', 'editor',
       'Puter 文本编辑器', '本地内置 UTF-8 文本编辑器',
       'https://builtins.namespaces.puter.com/editor/index.html', 1, 1
WHERE NOT EXISTS (SELECT 1 FROM apps WHERE name = 'editor');

-- Only update our migration-owned row, never a user-owned name collision.
UPDATE apps SET index_url = 'https://builtins.namespaces.puter.com/editor/index.html'
WHERE uid = 'app-bdfc3bd7-2216-4881-b9e1-3b982a200063' AND name = 'editor';

INSERT INTO app_filetype_association (app_id, type)
SELECT id, 'txt' FROM apps
WHERE uid = 'app-bdfc3bd7-2216-4881-b9e1-3b982a200063'
  AND NOT EXISTS (SELECT 1 FROM app_filetype_association
                  WHERE app_id = apps.id AND type = 'txt');
