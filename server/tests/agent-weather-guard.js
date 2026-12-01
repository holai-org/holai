/**
 * The phrase guard for weather questions — small local models route
 * "какая погода сейчас в Нью-Йорке?" to the time action ('now') because of
 * "сейчас", so the obvious phrasings must route to orbit 'weather'
 * deterministically (with the place recovered from the question). Also
 * checks the geocoder's best-hit selection (live network probe + pure
 * unit part):
 *   node tests/agent-weather-guard.js
 */
const { timeDateAsk, weatherAsk, placeFromTranscript } = require('../src/services/agent');
const orbit = require('../plugins/orbit/index.js');
const { resolvePlace, pickBest } = orbit.constructor;

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x ? ` — ${JSON.stringify(x).slice(0, 260)}` : ''}`)));

// weather phrasings → 'weather'
check('en weather', weatherAsk('what is the weather in New York?') === 'weather');
check('en weather now', weatherAsk('what is the weather now?') === 'weather');
check('ru weather', weatherAsk('Какая погода сейчас в Нью-Йорке?') === 'weather');
check('ru weather 2', weatherAsk('Какая погода сейчас в Москве?') === 'weather');
check('de weather', weatherAsk('Wie ist das Wetter in Berlin?') === 'weather');
check('es weather', weatherAsk('¿qué tiempo hace en Madrid?') === 'weather');
check('fr weather', weatherAsk('quel temps fait-il à Paris ?') === 'weather');
check('pl weather', weatherAsk('Jaka jest pogoda w Warszawie?') === 'weather');
check('nl weather', weatherAsk('Hoe is het weer vandaag?') === 'weather');

// time/date still win when both could match ("qué hora" over weather words)
check('time beats weather', timeDateAsk('¿qué hora es?') === 'now');
check('time untouched', timeDateAsk('what time is it?') === 'now');

// NOT a weather ask — must stay null
check('home temperature untouched', weatherAsk('какая температура в гостиной?') === null);
check('device phrase untouched', weatherAsk('turn off the kitchen light') === null);
check('empty', weatherAsk('') === null);

// place extraction from the question (the guard recovers it when the model
// drops args.place)
check('ru place', placeFromTranscript('Какая погода сейчас в Нью-Йорке?') === 'Нью-Йорке');
check('ru place 2', placeFromTranscript('Какая погода сейчас в Москве?') === 'Москве');
check('ru place mid-sentence', placeFromTranscript('Какая погода в Москве сегодня?') === 'Москве');
check('en place', placeFromTranscript('What is the weather in New York?') === 'New York');
check('en place for', placeFromTranscript("what's the forecast for London today") === 'London');
check('de place', placeFromTranscript('Wie ist das Wetter in Berlin?') === 'Berlin');
check('fr place', placeFromTranscript('quel temps fait-il à Paris ?') === 'Paris');
check('pl place', placeFromTranscript('Jaka jest pogoda w Warszawie?') === 'Warszawie');
check('no place', placeFromTranscript('what is the weather now?') === null);
check('article rejected', placeFromTranscript('what is the weather like in the morning?') === null);
check('home temp not a place', placeFromTranscript('какая температура в гостиной?') === null);

// pickBest: biggest population wins ("Moskva" Tajik village has the exact
// name but Moscow RU out-populates everything)
const fake = [
  { name: 'Mackovice', admin1: 'South Moravian', country: 'Czechia', population: 380 },
  { name: 'Moscow', admin1: 'Moscow', country: 'Russia', population: 10381222 },
  { name: 'Moskva', admin1: 'Khatlon', country: 'Tajikistan', population: null },
];
check('pickBest population first', pickBest(fake).country === 'Russia');
check('pickBest no exact needed', pickBest(fake).name === 'Moscow');
check('pickBest empty', pickBest([]) === null);

// live probes: the reported regressions + the Cyrillic pipeline
async function liveProbes() {
  if (process.env.NO_NET) {
    console.log('skip live geocoder probes (NO_NET)');
    return;
  }
  const hit = await resolvePlace('MOSKOW');
  check('MOSKOW → Moscow RU', hit && hit.name === 'Moscow' && hit.country === 'Russia', hit);
  const nyc = await resolvePlace('New York');
  check('New York → NYC', nyc && nyc.population > 1000000, nyc);
  const moskve = await resolvePlace('Москве');
  check('Москве → Moscow RU', moskve && moskve.name === 'Moscow' && moskve.country === 'Russia', moskve);
  const nyorke = await resolvePlace('Нью-Йорке');
  check('Нью-Йорке → NYC', nyorke && nyorke.population > 1000000, nyorke);
  const tveri = await resolvePlace('Твери');
  check('Твери → Tver RU', tveri && /Tver/.test(tveri.name) && tveri.country === 'Russia' && tveri.population > 100000, tveri);
}

liveProbes()
  .catch((err) => { failures++; console.log(`FAIL live probe error — ${err.message}`); })
  .then(() => {
    console.log(failures ? `\n${failures} check(s) FAILED` : '\nall weather-guard checks passed');
    process.exit(failures ? 1 : 0);
  });
