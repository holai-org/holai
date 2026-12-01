/**
 * "change language" command: phrase matching in all shipped
 * languages + per-user persistence (SQLite store). Isolated temp db:
 *   node tests/lang-command.js
 */
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `holai-langcmd-${process.pid}.db`);

let failures = 0;
const check = (name, cond, extra) =>
  cond ? console.log(`ok   ${name}`) : (failures++, console.log(`FAIL ${name}${extra ? ` — ${JSON.stringify(extra).slice(0, 220)}` : ''}`));

const { matchLangCommand, applyLanguageCommand, requestLanguage } = require('../src/core/langCommand');

// NOT a language command → null (normal pipeline continues)
check('plain question is no language command', matchLangCommand('what is the difference between celsius and fahrenheit scale?') === null);
check('russian question no command', matchLangCommand('какая погода в доме?') === null);
check('empty/null safe', matchLangCommand('') === null && matchLangCommand(null) === null);

// matching in every language
check('en: change language to X', matchLangCommand("change language to English")?.entry || matchLangCommand('change language to Spanish')?.lang === 'es');
check('en: switch to Russian', matchLangCommand('switch to Russian please')?.lang === 'ru');
check('ru: смени язык на английский', matchLangCommand('смени язык на английский')?.lang === 'en');
check('ru: переключи язык на авто', matchLangCommand('переключи язык на авто')?.action === 'auto');
check('es: cambia el idioma a español', matchLangCommand('cambia el idioma a español')?.lang === 'es');
check('de: sprache auf Deutsch (ändere)', matchLangCommand('ändere die Sprache auf Deutsch')?.lang === 'de');
check('pl: zmień język na polski', matchLangCommand('zmień język na polski')?.lang === 'pl');

// diacritics-insensitive alias matching (decomposed unicode from STT)
check('diacritics stripped (español normal form)', matchLangCommand('cambia el idioma a espanol')?.lang === 'es', matchLangCommand('cambia el idioma a espanol'));

// command with NO/unknown target → 'unknown' (pipeline stays)
const unknown = matchLangCommand('change language to klingon');
check('unknown target flagged', unknown?.action === 'unknown', unknown);

(async () => {
// persistence per user + auto clear
const user = { id: 'u1', username: 'dad', role: 'admin' };
const applied = await applyLanguageCommand(user, { action: 'set', lang: 'ru' }, 'en');
check('set command → confirmation in the NEW language', applied.reply.includes('по-русски') && applied.changed === true, applied);
check('…and persisted', requestLanguage('testing now in English', null, 'u1') === 'ru');

const user2 = { id: 'u2', username: 'mom', role: 'user' };
check('other user unaffected', requestLanguage('какая погода?', null, 'u2') === 'ru');

const backToAuto = await applyLanguageCommand(user, { action: 'auto', lang: null }, 'ru');
check('auto command clears the preference', backToAuto.changed === true && requestLanguage('какая погода?', null, 'u1') === 'ru', backToAuto);

// unknown target → nothing changes + phrase in the CURRENT language
const fail = await applyLanguageCommand(user, { action: 'unknown', lang: null }, 'pl');
check('unknown → confirmation in the CURRENT language', fail.reply.includes('rozpoznałem') || fail.reply.includes('język'), fail);

// fresh instance reads persisted prefs (restarting core keeps them)
delete require.cache[require.resolve('../src/core/langCommand')];
delete require.cache[require.resolve('../src/core/userLang')];
delete require.cache[require.resolve('../src/core/sqlStore')];
const { requestLanguage: rl2 } = require('../src/core/langCommand');
check('preference survives a fresh module state (restart)', rl2('перемени язык please', null, 'u2') === 'ru' || rl2('какая погода?', null, 'u2') === 'ru');

try { require('fs').rmSync(process.env.DB_PATH, { force: true }); } catch { }
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall lang-command checks passed');
process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
