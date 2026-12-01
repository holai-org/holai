/**
 * The time/date guard: obvious "what time / what date" phrasings (all UI
 * languages) must route to the orbit tool deterministically — small local
 * models answer them from memory with invented readings.
 * Pure logic test, no server started:
 *   node tests/agent-timedate-guard.js
 */
const { timeDateAsk } = require('../src/services/agent');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 260)}` : ''}`)));

// time
check('en time', timeDateAsk('what time is it now?') === 'now');
check('en time 2', timeDateAsk('tell me the time') === 'now');
check('ru time', timeDateAsk('который час?') === 'now');
check('ru time 2', timeDateAsk('сколько сейчас времени') === 'now');
check('de time', timeDateAsk('wie spät ist es?') === 'now');
check('es time', timeDateAsk('¿qué hora es?') === 'now');
check('fr time', timeDateAsk('quelle heure est-il') === 'now');
check('nl time', timeDateAsk('hoe laat is het?') === 'now');
check('pl time', timeDateAsk('która jest godzina?') === 'now');

// date
check('en date', timeDateAsk('what is the date today?') === 'date');
check('en date 2', timeDateAsk('what day is it?') === 'date');
check('ru date', timeDateAsk('какое сегодня число?') === 'date');
check('de date', timeDateAsk('welches datum haben wir?') === 'date');
check('es date', timeDateAsk('¿qué fecha es hoy?') === 'date');
check('fr date', timeDateAsk('quelle est la date') === 'date');
check('nl date', timeDateAsk('welke dag is het vandaag?') === 'date');
check('pl date', timeDateAsk('jaka jest dzisiaj data?') === 'date');

// NOT an ask — must stay null
check('general question untouched', timeDateAsk('tell me about time zones in europe') === null);
check('device phrase untouched', timeDateAsk('turn off the kitchen light') === null);
check('weather untouched', timeDateAsk('what is the weather tomorrow') === null);
check('famous birthday untouched', timeDateAsk('Когда день рождения Пушкина?') === null);
check('famous birthday untouched 2', timeDateAsk('какой день рождения у Пушкина?') === null);
check('pl birthday untouched', timeDateAsk('kiedy są urodziny Mickiewicza?') === null);
check('ru date still fires', timeDateAsk('какой сегодня день?') === 'date');
check('empty', timeDateAsk('') === null);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall time/date guard checks passed');
process.exit(failures ? 1 : 0);
