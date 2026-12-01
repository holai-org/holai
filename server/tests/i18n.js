/**
 * Server i18n: answers/service messages follow the question
 * language. Pure logic test, no server started:
 *   node tests/i18n.js
 */
const i18n = require('../src/core/i18n');
const { Agent } = require('../src/services/agent');
const { matchLangCommand } = require('../src/core/langCommand');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 260)}` : ''}`)));

// detection
check('russian question detected', i18n.detectLanguage('какие выключатели есть в доме') === 'ru');
check('explicit BCP-47 es-419 → es', i18n.detectLanguage('hola', 'es-419') === 'es');
check('explicit unknown falls back to text', i18n.detectLanguage('как дела', 'xx') === 'ru');
check('plain english default', i18n.detectLanguage('switch off the kitchen light') === 'en');
check('german diacritics hint', i18n.detectLanguage('Schalte bitte die Lampe in der Küche aus') === 'de');
check('polish diacritics hint', i18n.detectLanguage('wyłącz światło proszę') === 'pl');
check('french diacritics hint', i18n.detectLanguage("Allume la lumière de la cuisine s'il te plaît") === 'fr');
check('dutch phrase hint', i18n.detectLanguage('zet de lamp aan in de keuken') === 'nl');
check('german question not mistaken for french', i18n.detectLanguage('Schalte die Lampe in der Küche aus') === 'de');

// translation
check('ru catalog lookup', i18n.t('ru', 'DONE') === 'Готово.');
check('fr catalog lookup', i18n.t('fr', 'DONE') === 'C’est fait.');
check('nl catalog lookup', i18n.t('nl', 'DONE') === 'Klaar.');
check('missing language falls back to en', i18n.t('xx', 'DONE') === 'Done.');
check('unknown key returns the key itself', i18n.t('ru', 'NOPE') === 'NOPE');
check('var substitution', i18n.t('ru', 'SORRY_ERROR', { error: 'boom' }) === 'Извините: boom');
check('var on untranslated text', i18n.t('en', 'SORRY_ERROR', { error: 'x' }) === 'Sorry: x');

// agent integration: the mock matcher replies in the question language
const agent = Object.create(Agent.prototype);
const noMatch = agent.mockDecide('какие камеры подключены', []);
check('agent no-tool reply is russian for a russian question', noMatch.reply === i18n.t('ru', 'NO_TOOL'), noMatch);
check('agent rationale carries the language', /ru/.test(noMatch.rationale), noMatch);
const enMatch = agent.mockDecide('turn the kitchen light off', [{
  name: 'manage_light', description: 'Managing lighting in the smart home rooms (switch on, off).',
  parameters: { type: 'object', properties: { action: { type: 'string', enum: ['on', 'off'] } }, required: ['action'] },
}]);
check('english match still works (tool name correct)', enMatch.tool === 'manage_light' && enMatch.args.action === 'off', enMatch);

// spoken "change language" command in the new languages
check('french change-language command', matchLangCommand('change la langue en français').lang === 'fr');
check('french auto command', matchLangCommand('change la langue en automatique').action === 'auto');
check('dutch change-language command', matchLangCommand('verander de taal naar Nederlands').lang === 'nl');
check('french language naming', matchLangCommand('changer la langue en néerlandais').lang === 'nl');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall i18n checks passed');
process.exit(failures ? 1 : 0);
