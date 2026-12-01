/**
 * Orbit plugin — place, local time and the day around the home.
 *
 * One tool named "orbit": geocode + persist the home location (Open-Meteo
 * geocoding, no API key), answer the current time/date in the place's
 * timezone, fetch weather forecasts (Open-Meteo) and public holidays
 * (Nager.Date), and maintain alarms + birthdays with a scheduler that runs
 * in the core process and pushes reminders onto the home event bus (phones
 * get them via the hub).
 *
 * The chat fallback (ollama) calls action 'facts' each turn, so general
 * questions about weather/time/holidays are answered with real data.
 *
 * Uses ONLY the host plugin API (ctx.dataDir / ctx.sqlStore / ctx.logger /
 * ctx.publish). Degrades everywhere: an unreachable external service is
 * reported verbatim while alarms/birthdays keep working (they only need
 * local time).
 */

const GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const HOLIDAYS_URL = 'https://date.nager.at/api/v3/PublicHolidays';

/** Alarm check cadence — 4 samples per minute, every alarm fires once. */
const TICK_MS = 15000;
/** Birthday/holiday reminders fire when the local clock reaches this hour. */
const REMINDER_HOUR = 9;
/** A "next holiday" notice is sent when it is at most this far away. */
const HOLIDAY_LEAD_DAYS = 3;
/** Facts for the chat fallback are cached for this long. */
const FACTS_TTL_MS = 10 * 60 * 1000;

/** Locale used to spell weekday/month words per phrase language. */
const LOCALES = { en: 'en-GB', ru: 'ru-RU', es: 'es-ES', de: 'de-DE', pl: 'pl-PL', fr: 'fr-FR', nl: 'nl-NL' };

/**
 * Place-name variants the geocoder cannot match on its own: foreign
 * spellings ("Moskow" → Mackovice, Czechia) and Cyrillic — the index is
 * latin-only ("Москва" returns nothing at all). Key = lowercased query,
 * value = canonical name to search instead. Locative forms included
 * because the model passes the inflected name from the user's sentence
 * ("в Москве" → "Москве").
 */
const PLACE_ALIASES = {
  moskow: 'Moscow', moskau: 'Moscow', moskva: 'Moscow',
  москва: 'Moscow', москве: 'Moscow', москву: 'Moscow',
  kiev: 'Kyiv', kiew: 'Kyiv', kyiv: 'Kyiv',
  киев: 'Kyiv', киеве: 'Kyiv',
  'нью-йорк': 'New York', 'нью-йорке': 'New York', 'нью-йорку': 'New York',
  'санкт-петербург': 'Saint Petersburg', 'санкт-петербурге': 'Saint Petersburg',
  лондон: 'London', лондоне: 'London',
  париж: 'Paris', париже: 'Paris', парижу: 'Paris',
  берлин: 'Berlin', берлине: 'Berlin',
  минск: 'Minsk', минске: 'Minsk',
  сочи: 'Sochi',
  варшава: 'Warsaw', варшаве: 'Warsaw', варшаву: 'Warsaw',
  warszawa: 'Warsaw', warszawie: 'Warsaw',
  pekin: 'Beijing', peking: 'Beijing',
};

/**
 * Cyrillic → latin (BGN-ish). The geocoder's index is latin-only, so a
 * Cyrillic query is transliterated (and de-inflected — see resolvePlace)
 * before searching.
 */
const CYR = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function translit(s) {
  let out = '';
  for (const ch of String(s || '')) {
    const low = ch.toLowerCase();
    const t = CYR[low];
    if (t === undefined) out += ch;
    else out += ch === low ? t : t.charAt(0).toUpperCase() + t.slice(1);
  }
  return out;
}

/** Search candidates for an inflected Cyrillic place name: translit as-is,
 *  then the de-inflected stem ("Казани" → "Kazan'и" → "Kazan"), then the
 *  stem with -a ("Москве" → "Москв" → "Москвa" → "Moskva"). */
function cyrCandidates(q) {
  const m = String(q).match(/^(.*?)([а-яё]+)$/i);
  const stem = m ? m[1] + m[2].replace(/(?:ем|ом|ей|ой|ах|ях|[еиуюы])$/, '') : q;
  const list = [translit(q), translit(stem), `${translit(stem)}a`];
  return [...new Set(list.filter(Boolean))];
}

/** ISO weekday words (1 = Monday … 7 = Sunday) for the weekdays parameter. */
const WEEKDAY_WORDS = { mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6, sun: 7 };

/** WMO weather-interpretation code → condition key (words live in COND). */
function conditionKey(wmo) {
  if (wmo === 0) return 'CLEAR';
  if (wmo === 1 || wmo === 2) return 'PARTLY';
  if (wmo === 3) return 'OVERCAST';
  if (wmo === 45 || wmo === 48) return 'FOG';
  if (wmo === 51 || wmo === 53 || wmo === 55 || wmo === 80 || wmo === 81) return 'DRIZZLE';
  if (wmo === 61 || wmo === 63) return 'RAIN';
  if (wmo === 65 || wmo === 82) return 'HEAVY_RAIN';
  if (wmo === 56 || wmo === 57 || wmo === 66 || wmo === 67) return 'SLEET';
  if ((wmo >= 71 && wmo <= 77) || wmo === 85 || wmo === 86) return 'SNOW';
  if (wmo >= 95) return 'STORM';
  return 'PARTLY';
}

const COND = {
  en: { CLEAR: 'clear sky', PARTLY: 'partly cloudy', OVERCAST: 'overcast', FOG: 'fog', DRIZZLE: 'drizzle', RAIN: 'rain', HEAVY_RAIN: 'heavy rain', SLEET: 'sleet', SNOW: 'snow', STORM: 'thunderstorm' },
  ru: { CLEAR: 'ясно', PARTLY: 'переменная облачность', OVERCAST: 'пасмурно', FOG: 'туман', DRIZZLE: 'морось', RAIN: 'дождь', HEAVY_RAIN: 'сильный дождь', SLEET: 'гололёд', SNOW: 'снег', STORM: 'гроза' },
  es: { CLEAR: 'cielo despejado', PARTLY: 'parcialmente nublado', OVERCAST: 'cubierto', FOG: 'niebla', DRIZZLE: 'llovizna', RAIN: 'lluvia', HEAVY_RAIN: 'lluvia fuerte', SLEET: 'aguanieve', SNOW: 'nieve', STORM: 'tormenta' },
  de: { CLEAR: 'klarer Himmel', PARTLY: 'teils wolkig', OVERCAST: 'bedeckt', FOG: 'Nebel', DRIZZLE: 'Nieselregen', RAIN: 'Regen', HEAVY_RAIN: 'starker Regen', SLEET: 'Schneeregen', SNOW: 'Schnee', STORM: 'Gewitter' },
  pl: { CLEAR: 'bezchmurnie', PARTLY: 'niewielkie zachmurzenie', OVERCAST: 'pochmurno', FOG: 'mgła', DRIZZLE: 'mżawka', RAIN: 'deszcz', HEAVY_RAIN: 'ulewa', SLEET: 'deszcz ze śniegiem', SNOW: 'śnieg', STORM: 'burza' },
  fr: { CLEAR: 'ciel dégagé', PARTLY: 'partiellement nuageux', OVERCAST: 'couvert', FOG: 'brouillard', DRIZZLE: 'bruine', RAIN: 'pluie', HEAVY_RAIN: 'pluie forte', SLEET: 'neige fondue', SNOW: 'neige', STORM: 'orage' },
  nl: { CLEAR: 'onbewolkt', PARTLY: 'half bewolkt', OVERCAST: 'bewolkt', FOG: 'mist', DRIZZLE: 'motregen', RAIN: 'regen', HEAVY_RAIN: 'zware regen', SLEET: 'ijzel', SNOW: 'sneeuw', STORM: 'onweer' },
};

const REPEAT_KEY = { once: 'REPEAT_ONCE', daily: 'REPEAT_DAILY', weekdays: 'REPEAT_WEEKDAYS' };

/** Service phrases of the tool + the scheduled pushes. en is the fallback. */
const PHRASES = {
  en: {
    REPEAT_ONCE: 'once', REPEAT_DAILY: 'daily', REPEAT_WEEKDAYS: 'Mon–Fri',
    NO_LOCATION: 'No home location set — say "set the home location to <your city>".',
    LOC_SET: 'Home location set: {name}{admin}, {country} (time zone {tz}).',
    GEO_FAIL: 'Could not find the place (name unknown or the geocoding service is unreachable): {place}',
    NOW: '{weekday}, {date}, {time}.',
    TIME: 'It is {time}.',
    DATE: '{weekday}, {date}.',
    WEATHER_ABOVE: '{place}: now {temp}°C, {cond}, wind {wind} km/h.',
    WEATHER_DAY: '{due}: {cond}, {min}–{max}°C, rain chance {rain}%.',
    FORECAST_FAIL: 'The weather service is unreachable: {error}',
    ALARMS_TITLE: 'Alarms:',
    ALARM_ITEM: '{time} ({repeat}){tail} [id {id}]',
    ALARM_SET: 'Alarm at {time} set ({repeat}).',
    ALARM_BAD_TIME: 'Alarm time must be HH:MM (24 h), e.g. 07:30.',
    ALARM_BAD_DURATION: 'Not a valid alarm time or interval: “{value}” — use HH:MM, minutes, or “2h30”.',
    ALARM_IN_PAST: 'The alarm time {date} {time} has already passed.',
    ALARM_REMOVED: 'Removed alarms: {count}.',
    ALARM_NONE: 'No alarms set.',
    BD_TITLE: 'Birthdays:',
    BD_ADDED: 'Birthday added: {name}, {date}.',
    BD_BAD_DATE: 'Cannot parse the date "{date}" — use YYYY-MM-DD or DD.MM.',
    BD_REMOVED: 'Birthday removed: {name}.',
    BD_NOT_FOUND: 'No birthday entry named "{name}".',
    BD_EMPTY: 'No birthdays saved.',
    IMPORTED: 'Imported {ok} of {total} entries ({skipped} skipped — no date found).',
    IMPORT_EMPTY: 'Nothing importable found in the text.',
    HOLIDAYS_TITLE: 'Public holidays {year} ({country}):',
    HOLIDAY_ITEM: '{date}: {name}',
    HOLIDAY_FAIL: 'The holiday service is unreachable: {error}',
    COUNTRY_FAIL: 'No country — set the home location first or pass an ISO country code.',
    DUE_TODAY: 'today',
    DUE_TOMORROW: 'tomorrow',
    DUE_IN: 'in {n} days',
    IN_N_DAYS: 'in {n} days ({date})',
    ALARM_PUSH: 'Alarm {time}: {label}',
    ALARM_PUSH_PLAIN: 'Alarm {time}',
    BD_PUSH_TODAY: 'Birthdays today: {list}.',
    BD_PUSH_SOON: 'Birthdays soon: {list}.',
    HOLIDAY_PUSH: 'Ahead: {name} — public holiday on {date} ({due}).',
  },
  ru: {
    REPEAT_ONCE: 'однократно', REPEAT_DAILY: 'ежедневно', REPEAT_WEEKDAYS: 'Пн–Пт',
    NO_LOCATION: 'Место дома не задано — скажите «установи местоположение дома: <ваш город>».',
    LOC_SET: 'Место дома установлено: {name}{admin}, {country} (часовой пояс {tz}).',
    GEO_FAIL: 'Не удалось найти место (имя неизвестно или сервис геокодирования недоступен): {place}',
    NOW: '{weekday}, {date}, {time}.',
    TIME: 'Сейчас {time}.',
    DATE: '{weekday}, {date}.',
    WEATHER_ABOVE: '{place}: сейчас {temp}°C, {cond}, ветер {wind} км/ч.',
    WEATHER_DAY: '{due}: {cond}, {min}–{max}°C, вероятность осадков {rain}%.',
    FORECAST_FAIL: 'Сервис погоды недоступен: {error}',
    ALARMS_TITLE: 'Будильники:',
    ALARM_ITEM: '{time} ({repeat}){tail} [id {id}]',
    ALARM_SET: 'Будильник на {time} установлен ({repeat}).',
    ALARM_BAD_TIME: 'Время будильника — ЧЧ:ММ (24 часа), например 07:30.',
    ALARM_BAD_DURATION: 'Неверное время или интервал будильника: «{value}» — используйте ЧЧ:ММ, минуты или «2ч30».',
    ALARM_IN_PAST: 'Время будильника {date} {time} уже прошло.',
    ALARM_REMOVED: 'Удалено будильников: {count}.',
    ALARM_NONE: 'Будильников нет.',
    BD_TITLE: 'Дни рождения:',
    BD_ADDED: 'День рождения добавлен: {name}, {date}.',
    BD_BAD_DATE: 'Не удалось разобрать дату «{date}» — используйте ГГГГ-ММ-ДД или ДД.ММ.',
    BD_REMOVED: 'День рождения удалён: {name}.',
    BD_NOT_FOUND: 'Записи о дне рождения «{name}» нет.',
    BD_EMPTY: 'Дней рождения нет.',
    IMPORTED: 'Импортировано {ok} из {total} (пропущено {skipped} — нет даты).',
    IMPORT_EMPTY: 'В тексте нет строк с датой.',
    HOLIDAYS_TITLE: 'Праздники {year} ({country}):',
    HOLIDAY_ITEM: '{date}: {name}',
    HOLIDAY_FAIL: 'Сервис праздников недоступен: {error}',
    COUNTRY_FAIL: 'Нет страны — сначала задайте место дома или передайте ISO-код страны.',
    DUE_TODAY: 'сегодня',
    DUE_TOMORROW: 'завтра',
    DUE_IN: 'через {n} дней',
    IN_N_DAYS: 'через {n} дней ({date})',
    ALARM_PUSH: 'Будильник {time}: {label}',
    ALARM_PUSH_PLAIN: 'Будильник {time}',
    BD_PUSH_TODAY: 'Дни рождения сегодня: {list}.',
    BD_PUSH_SOON: 'Скоро дни рождения: {list}.',
    HOLIDAY_PUSH: 'Впереди: {name} — праздник {date} ({due}).',
  },
  es: {
    REPEAT_ONCE: 'una vez', REPEAT_DAILY: 'a diario', REPEAT_WEEKDAYS: 'Lu–Vi',
    NO_LOCATION: 'No hay ubicación de la casa — di "pon la ubicación de la casa en <tu ciudad>".',
    LOC_SET: 'Ubicación fijada: {name}{admin}, {country} (huso horario {tz}).',
    GEO_FAIL: 'No encontré el lugar (nombre desconocido o el servicio de geocodificación no responde): {place}',
    NOW: '{weekday}, {date}, {time}.',
    TIME: 'Son las {time}.',
    DATE: '{weekday}, {date}.',
    WEATHER_ABOVE: '{place}: ahora {temp}°C, {cond}, viento {wind} km/h.',
    WEATHER_DAY: '{due}: {cond}, {min}–{max}°C, probabilidad de lluvia {rain}%.',
    FORECAST_FAIL: 'El servicio del tiempo no responde: {error}',
    ALARMS_TITLE: 'Alarmas:',
    ALARM_ITEM: '{time} ({repeat}){tail} [id {id}]',
    ALARM_SET: 'Alarma a las {time} fijada ({repeat}).',
    ALARM_BAD_TIME: 'La hora debe ser HH:MM (24 h), por ejemplo 07:30.',
    ALARM_BAD_DURATION: 'No es hora ni intervalo válido: “{value}” — usa HH:MM, minutos o “2h30”.',
    ALARM_IN_PAST: 'La hora de la alarma {date} {time} ya pasó.',
    ALARM_REMOVED: 'Alarmas quitadas: {count}.',
    ALARM_NONE: 'No hay alarmas.',
    BD_TITLE: 'Cumpleaños:',
    BD_ADDED: 'Cumpleaños añadido: {name}, {date}.',
    BD_BAD_DATE: 'No pude interpretar la fecha "{date}" — usa AAAA-MM-DD o DD.MM.',
    BD_REMOVED: 'Cumpleaños quitado: {name}.',
    BD_NOT_FOUND: 'No hay ninguna entrada "{name}".',
    BD_EMPTY: 'No hay cumpleaños guardados.',
    IMPORTED: 'Importados {ok} de {total} ({skipped} omitidos — sin fecha).',
    IMPORT_EMPTY: 'En el texto no hay entradas con fecha.',
    HOLIDAYS_TITLE: 'Festivos {year} ({country}):',
    HOLIDAY_ITEM: '{date}: {name}',
    HOLIDAY_FAIL: 'El servicio de festivos no responde: {error}',
    COUNTRY_FAIL: 'Falta el país — fija primero la ubicación de la casa o pasa un código ISO.',
    DUE_TODAY: 'hoy',
    DUE_TOMORROW: 'mañana',
    DUE_IN: 'en {n} días',
    IN_N_DAYS: 'en {n} días ({date})',
    ALARM_PUSH: 'Alarma {time}: {label}',
    ALARM_PUSH_PLAIN: 'Alarma {time}',
    BD_PUSH_TODAY: 'Cumpleaños hoy: {list}.',
    BD_PUSH_SOON: 'Cumpleaños pronto: {list}.',
    HOLIDAY_PUSH: 'Próximo: {name} — festivo el {date} ({due}).',
  },
  de: {
    REPEAT_ONCE: 'einmalig', REPEAT_DAILY: 'täglich', REPEAT_WEEKDAYS: 'Mo–Fr',
    NO_LOCATION: 'Kein Heimatort gesetzt — sage "setze den Heimatort auf <deine Stadt>".',
    LOC_SET: 'Heimatort gesetzt: {name}{admin}, {country} (Zeitzone {tz}).',
    GEO_FAIL: 'Ort nicht gefunden (Name unbekannt oder Geocoding-Dienst nicht erreichbar): {place}',
    NOW: '{weekday}, {date}, {time}.',
    TIME: 'Es ist {time}.',
    DATE: '{weekday}, {date}.',
    WEATHER_ABOVE: '{place}: jetzt {temp}°C, {cond}, Wind {wind} km/h.',
    WEATHER_DAY: '{due}: {cond}, {min}–{max}°C, Regenwahrscheinlichkeit {rain}%.',
    FORECAST_FAIL: 'Der Wetterdienst ist nicht erreichbar: {error}',
    ALARMS_TITLE: 'Alarme:',
    ALARM_ITEM: '{time} ({repeat}){tail} [id {id}]',
    ALARM_SET: 'Alarm um {time} gesetzt ({repeat}).',
    ALARM_BAD_TIME: 'Uhrzeit muss HH:MM (24 h) sein, z. B. 07:30.',
    ALARM_BAD_DURATION: 'Keine gültige Uhrzeit und kein gültiges Intervall: „{value}“ — benutze HH:MM, Minuten oder „2h30“.',
    ALARM_IN_PAST: 'Die Alarmzeit {date} {time} liegt schon zurück.',
    ALARM_REMOVED: 'Entfernte Alarme: {count}.',
    ALARM_NONE: 'Keine Alarme gesetzt.',
    BD_TITLE: 'Geburtstage:',
    BD_ADDED: 'Geburtstag hinzugefügt: {name}, {date}.',
    BD_BAD_DATE: 'Datum "{date}" nicht lesbar — benutze JJJJ-MM-TT oder TT.MM.',
    BD_REMOVED: 'Geburtstag entfernt: {name}.',
    BD_NOT_FOUND: 'Kein Eintrag "{name}".',
    BD_EMPTY: 'Keine Geburtstage gespeichert.',
    IMPORTED: 'Importiert: {ok} von {total} ({skipped} übersprungen — kein Datum).',
    IMPORT_EMPTY: 'Im Text stehen keine Zeilen mit Datum.',
    HOLIDAYS_TITLE: 'Feiertage {year} ({country}):',
    HOLIDAY_ITEM: '{date}: {name}',
    HOLIDAY_FAIL: 'Der Feiertagsdienst ist nicht erreichbar: {error}',
    COUNTRY_FAIL: 'Kein Land — erst den Heimatort setzen oder einen ISO-Ländercode übergeben.',
    DUE_TODAY: 'heute',
    DUE_TOMORROW: 'morgen',
    DUE_IN: 'in {n} Tagen',
    IN_N_DAYS: 'in {n} Tagen ({date})',
    ALARM_PUSH: 'Alarm {time}: {label}',
    ALARM_PUSH_PLAIN: 'Alarm {time}',
    BD_PUSH_TODAY: 'Geburtstage heute: {list}.',
    BD_PUSH_SOON: 'Geburtstage bald: {list}.',
    HOLIDAY_PUSH: 'Bald: {name} — Feiertag am {date} ({due}).',
  },
  pl: {
    REPEAT_ONCE: 'jednorazowo', REPEAT_DAILY: 'codziennie', REPEAT_WEEKDAYS: 'Pn–Pt',
    NO_LOCATION: 'Nie ustawiono miejsca domu — powiedz „ustaw lokalizację domu na <twoje miasto>”.',
    LOC_SET: 'Miejsce domu ustawione: {name}{admin}, {country} (strefa czasowa {tz}).',
    GEO_FAIL: 'Nie znaleziono miejsca (nazwa nieznana albo usługa geokodowania nie odpowiada): {place}',
    NOW: '{weekday}, {date}, {time}.',
    TIME: 'Jest {time}.',
    DATE: '{weekday}, {date}.',
    WEATHER_ABOVE: '{place}: teraz {temp}°C, {cond}, wiatr {wind} km/h.',
    WEATHER_DAY: '{due}: {cond}, {min}–{max}°C, szansa deszczu {rain}%.',
    FORECAST_FAIL: 'Usługa pogody nie odpowiada: {error}',
    ALARMS_TITLE: 'Budziki:',
    ALARM_ITEM: '{time} ({repeat}){tail} [id {id}]',
    ALARM_SET: 'Budzik na {time} ustawiony ({repeat}).',
    ALARM_BAD_TIME: 'Godzina musi być HH:MM (24 h), np. 07:30.',
    ALARM_BAD_DURATION: 'To nie godzina ani interwał: „{value}” — użyj HH:MM, minut albo „2h30”.',
    ALARM_IN_PAST: 'Czas budzika {date} {time} już minął.',
    ALARM_REMOVED: 'Usunięte budziki: {count}.',
    ALARM_NONE: 'Brak budzików.',
    BD_TITLE: 'Urodziny:',
    BD_ADDED: 'Urodziny dodane: {name}, {date}.',
    BD_BAD_DATE: 'Nie umiem odczytać daty „{date}” — użyj RRRR-MM-DD albo DD.MM.',
    BD_REMOVED: 'Urodziny usunięte: {name}.',
    BD_NOT_FOUND: 'Nie ma wpisu „{name}”.',
    BD_EMPTY: 'Nie ma zapisanych urodzin.',
    IMPORTED: 'Zaimportowano {ok} z {total} (pominięto {skipped} — brak daty).',
    IMPORT_EMPTY: 'W tekście nie ma linii z datą.',
    HOLIDAYS_TITLE: 'Święta {year} ({country}):',
    HOLIDAY_ITEM: '{date}: {name}',
    HOLIDAY_FAIL: 'Usługa świąt nie odpowiada: {error}',
    COUNTRY_FAIL: 'Brak kraju — najpierw ustaw miejsce domu albo podaj kod kraju ISO.',
    DUE_TODAY: 'dzisiaj',
    DUE_TOMORROW: 'jutro',
    DUE_IN: 'za {n} dni',
    IN_N_DAYS: 'za {n} dni ({date})',
    ALARM_PUSH: 'Budzik {time}: {label}',
    ALARM_PUSH_PLAIN: 'Budzik {time}',
    BD_PUSH_TODAY: 'Urodziny dzisiaj: {list}.',
    BD_PUSH_SOON: 'Wkrótce urodziny: {list}.',
    HOLIDAY_PUSH: 'Niedługo: {name} — święto {date} ({due}).',
  },
  fr: {
    REPEAT_ONCE: 'une seule fois', REPEAT_DAILY: 'tous les jours', REPEAT_WEEKDAYS: 'lun–ven',
    NO_LOCATION: "Aucun lieu de la maison n'est défini — dites « définis le lieu de la maison : <votre ville> ».",
    LOC_SET: 'Lieu de la maison défini : {name}{admin}, {country} (fuseau horaire {tz}).',
    GEO_FAIL: 'Lieu introuvable (nom inconnu ou service de géocodage injoignable) : {place}',
    NOW: '{weekday}, {date}, {time}.',
    TIME: 'Il est {time}.',
    DATE: '{weekday}, {date}.',
    WEATHER_ABOVE: '{place} : actuellement {temp}°C, {cond}, vent {wind} km/h.',
    WEATHER_DAY: '{due} : {cond}, {min}–{max}°C, risque de pluie {rain}%.',
    FORECAST_FAIL: 'Le service météo est injoignable : {error}',
    ALARMS_TITLE: 'Réveils :',
    ALARM_ITEM: '{time} ({repeat}){tail} [id {id}]',
    ALARM_SET: 'Réveil à {time} défini ({repeat}).',
    ALARM_BAD_TIME: "L'heure du réveil doit être HH:MM (24 h), p. ex. 07:30.",
    ALARM_BAD_DURATION: 'Heure ou durée de réveil invalide : « {value} » — utilisez HH:MM, des minutes, ou « 2h30 ».',
    ALARM_IN_PAST: "L'heure du réveil {date} {time} est déjà passée.",
    ALARM_REMOVED: 'Réveils supprimés : {count}.',
    ALARM_NONE: 'Aucun réveil défini.',
    BD_TITLE: 'Anniversaires :',
    BD_ADDED: 'Anniversaire ajouté : {name}, {date}.',
    BD_BAD_DATE: 'Date « {date} » illisible — utilisez AAAA-MM-JJ ou JJ.MM.',
    BD_REMOVED: 'Anniversaire supprimé : {name}.',
    BD_NOT_FOUND: 'Aucune entrée « {name} ».',
    BD_EMPTY: 'Aucun anniversaire enregistré.',
    IMPORTED: 'Importé {ok} entrées sur {total} ({skipped} ignorées — pas de date).',
    IMPORT_EMPTY: 'Aucune ligne avec date trouvée dans le texte.',
    HOLIDAYS_TITLE: 'Jours fériés {year} ({country}) :',
    HOLIDAY_ITEM: '{date} : {name}',
    HOLIDAY_FAIL: 'Service des jours fériés injoignable : {error}',
    COUNTRY_FAIL: "Pas de pays — définissez d'abord le lieu de la maison ou passez un code pays ISO.",
    DUE_TODAY: "aujourd'hui",
    DUE_TOMORROW: 'demain',
    DUE_IN: 'dans {n} jours',
    IN_N_DAYS: 'dans {n} jours ({date})',
    ALARM_PUSH: 'Réveil {time} : {label}',
    ALARM_PUSH_PLAIN: 'Réveil {time}',
    BD_PUSH_TODAY: "Anniversaires aujourd'hui : {list}.",
    BD_PUSH_SOON: 'Anniversaires bientôt : {list}.',
    HOLIDAY_PUSH: 'Bientôt : {name} — jour férié le {date} ({due}).',
  },
  nl: {
    REPEAT_ONCE: 'eenmalig', REPEAT_DAILY: 'dagelijks', REPEAT_WEEKDAYS: 'ma–vr',
    NO_LOCATION: 'Geen huislocatie ingesteld — zeg "zet de huislocatie op <jouw stad>".',
    LOC_SET: 'Huislocatie ingesteld: {name}{admin}, {country} (tijdzone {tz}).',
    GEO_FAIL: 'Plaats niet gevonden (naam onbekend of de geocoder onbereikbaar): {place}',
    NOW: '{weekday}, {date}, {time}.',
    TIME: 'Het is {time}.',
    DATE: '{weekday}, {date}.',
    WEATHER_ABOVE: '{place}: nu {temp}°C, {cond}, wind {wind} km/u.',
    WEATHER_DAY: '{due}: {cond}, {min}–{max}°C, kans op regen {rain}%.',
    FORECAST_FAIL: 'De weerdienst is onbereikbaar: {error}',
    ALARMS_TITLE: 'Wekkers:',
    ALARM_ITEM: '{time} ({repeat}){tail} [id {id}]',
    ALARM_SET: 'Wekker op {time} ingesteld ({repeat}).',
    ALARM_BAD_TIME: 'Wekkertijd moet HH:MM zijn (24 u), bijv. 07:30.',
    ALARM_BAD_DURATION: 'Geen geldige wekkertijd of -interval: "{value}" — gebruik HH:MM, minuten, of "2u30".',
    ALARM_IN_PAST: 'De wekkertijd {date} {time} is al geweest.',
    ALARM_REMOVED: 'Verwijderde wekkers: {count}.',
    ALARM_NONE: 'Geen wekkers ingesteld.',
    BD_TITLE: 'Verjaardagen:',
    BD_ADDED: 'Verjaardag toegevoegd: {name}, {date}.',
    BD_BAD_DATE: 'Datum "{date}" niet leesbaar — gebruik JJJJ-MM-DD of DD.MM.',
    BD_REMOVED: 'Verjaardag verwijderd: {name}.',
    BD_NOT_FOUND: 'Geen item "{name}".',
    BD_EMPTY: 'Geen verjaardagen opgeslagen.',
    IMPORTED: '{ok} van {total} geïmporteerd ({skipped} overgeslagen — geen datum).',
    IMPORT_EMPTY: 'Geen regels met datum in de tekst gevonden.',
    HOLIDAYS_TITLE: 'Feestdagen {year} ({country}):',
    HOLIDAY_ITEM: '{date}: {name}',
    HOLIDAY_FAIL: 'Feestdagendienst onbereikbaar: {error}',
    COUNTRY_FAIL: 'Geen land — stel eerst de huislocatie in of geef een ISO-landcode.',
    DUE_TODAY: 'vandaag',
    DUE_TOMORROW: 'morgen',
    DUE_IN: 'over {n} dagen',
    IN_N_DAYS: 'over {n} dagen ({date})',
    ALARM_PUSH: 'Wekker {time}: {label}',
    ALARM_PUSH_PLAIN: 'Wekker {time}',
    BD_PUSH_TODAY: 'Verjaardagen vandaag: {list}.',
    BD_PUSH_SOON: 'Verjaardagen binnenkort: {list}.',
    HOLIDAY_PUSH: 'Aankomend: {name} — feestdag op {date} ({due}).',
  },
};

async function fetchJson(url, { timeoutMs = 12000, headers } = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const pad = (n) => String(n).padStart(2, '0');

/** Local state (settings/alarms/birthdays/fired/checks) in the SQLite store. */
function readData(ctx) {
  return { location: null, alarms: [], birthdays: [], fired: {}, checks: {}, notifyLang: 'en', ...ctx.sqlStore('data').get('data') };
}
function writeData(ctx, data) {
  ctx.sqlStore('data').set('data', data);
}

function say(lang, key, vars = {}) {
  let s = (PHRASES[lang] && PHRASES[lang][key]) || PHRASES.en[key] || key;
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(v == null ? '' : String(v));
  return s;
}

/** Localized lexemes of "for N days" (mostly plural handling for
 *  Russian; the other languages can express it with one form). */
const DUE_UNITS = {
  en: { pre: 'in', one: 'day', many: 'days' },
  es: { pre: 'en', one: 'día', many: 'días' },
  de: { pre: 'in', one: 'Tag', many: 'Tagen' },
  pl: { pre: 'za', one: 'dzień', many: 'dni' },
  fr: { pre: 'dans', one: 'jour', many: 'jours' },
  nl: { pre: 'over', one: 'dag', many: 'dagen' },
};

/** Localized "today / tomorrow / in N day-words" (plural-correct). */
function duePhrase(lang, n) {
  if (n === 0) return say(lang, 'DUE_TODAY');
  if (n === 1) return say(lang, 'DUE_TOMORROW');
  if (lang === 'ru') {
    const a = n % 100;
    const unit = (a >= 2 && a <= 4 && !(a >= 12 && a <= 14)) ? 'дня' : 'дней';
    return `через ${n} ${unit}`;
  }
  const u = DUE_UNITS[lang] || DUE_UNITS.en;
  return `${u.pre} ${n} ${n === 1 ? u.one : u.many}`;
}

/** Same without the today/tomorrow shortcuts — always "in N days". */
function inNPhrase(lang, n) {
  if (lang === 'ru') {
    const a = n % 100;
    const unit = (n === 1) ? 'день' : ((a >= 2 && a <= 4 && !(a >= 12 && a <= 14)) ? 'дня' : 'дней');
    return `через ${n} ${unit}`;
  }
  const u = DUE_UNITS[lang] || DUE_UNITS.en;
  return `${u.pre} ${n} ${n === 1 ? u.one : u.many}`;
}

/** Wall-clock parts of an instant in a timezone (or server-local without). */
function tzParts(tz, date = new Date()) {
  if (!tz) {
    return {
      year: String(date.getFullYear()), month: pad(date.getMonth() + 1), day: pad(date.getDate()),
      hour: pad(date.getHours()), minute: pad(date.getMinutes()),
      weekday: 'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[date.getDay()],
      weekdayISO: date.getDay() || 7,
    };
  }
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const o = {};
  for (const p of fmt.formatToParts(date)) if (p.type !== 'literal') o[p.type] = p.value;
  o.weekdayISO = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(o.weekday) + 1;
  return o;
}

/** 'YYYY-MM-DD' of an instant in a timezone (server-local without one). */
function dateKeyOf(tz, d = new Date()) {
  const p = tzParts(tz, d);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Parse a strict 'HH:MM'. */
function parseTime(s) {
  const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** Interval parse for 'in': minutes (number) or strings '90', '15m', '2h',
 *  '1h30'/'1h30m', '1:30'. @returns minutes or null */
function parseDuration(raw) {
  if (typeof raw === 'number' && isFinite(raw) && raw > 0) return Math.round(raw);
  const str = String(raw || '').trim().toLowerCase().replace(',', '.');
  if (!str) return null;
  let m = str.match(/^(\d+(?:\.\d+)?)\s*(?:h|hour|st|std)\s*(\d{1,2})?\s*(?:m|min\w*)?$/);
  if (m) return Math.round(parseFloat(m[1]) * 60 + (m[2] ? Number(m[2]) : 0));
  m = str.match(/^(\d+)\s*(?:m|min\w*)?$/);
  if (m) return Number(m[1]);
  m = str.match(/^(\d+)\s*:\s*([0-5]?\d)$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  return null;
}

/**
 * Loose birthday parse: '1990-05-12' (ISO), or dot/slash '12.05.1990' /
 * '12.05.' (slashes are treated like dots, day first).
 */
function parseBirthday(raw) {
  const s = String(raw || '').trim().replace(/\//g, '.');
  let m = s.match(/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})\.?$/);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return { y, m: mo, d };
  }
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?\.?$/);
  if (m) {
    const d = Number(m[1]), mo = Number(m[2]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    let y = m[3] == null ? null : Number(m[3]);
    if (y != null && y < 100) y += y < 25 ? 2000 : 1900;
    return { y, m: mo, d };
  }
  return null;
}

/** Days to the next occurrence of a birthday (0 = today) + the date key. */
function birthdayDistance(y, mm, dd, todayY, todayKey) {
  if (mm === 2 && dd === 29 && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) { mm = 3; dd = 1; }
  let year = todayY;
  let key = `${year}-${pad(mm)}-${pad(dd)}`;
  if (key < todayKey) key = `${++year}-${pad(mm)}-${pad(dd)}`;
  const days = Math.round((Date.UTC(Number(key.slice(0, 4)), mm - 1, dd) - Date.UTC(todayY, Number(todayKey.slice(5, 7)) - 1, Number(todayKey.slice(8, 10)))) / 86400000);
  return { key, days };
}

/** Upcoming birthdays sorted by days-until. */
function upcomingBirthdays(birthdays, todayKey, limit) {
  const todayY = Number(todayKey.slice(0, 4));
  return (birthdays || [])
    .map((b) => {
      const dist = birthdayDistance(b.y || todayY, b.m, b.d, todayY, todayKey);
      return { ...b, nextKey: dist.key, inDays: dist.days };
    })
    .sort((a, b) => a.inDays - b.inDays)
    .slice(0, limit == null ? undefined : limit);
}

/** Dist between two 'YYYY-MM-DD' keys, in whole days. */
function daysBetween(aKey, bKey) {
  return Math.round((
    Date.UTC(Number(bKey.slice(0, 4)), Number(bKey.slice(5, 7)) - 1, Number(bKey.slice(8, 10)))
    - Date.UTC(Number(aKey.slice(0, 4)), Number(aKey.slice(5, 7)) - 1, Number(aKey.slice(8, 10)))
  ) / 86400000);
}

/** ISO number (1 = Monday … 7 = Sunday) of a 'YYYY-MM-DD' date. */
function isoWeekdayOf(dateKey) {
  const d = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** ISO weekdays 1..7 from numbers ('0' = Sunday), names or a mixed list. */
function normWeekdays(list) {
  const items = Array.isArray(list) ? list : String(list || '').trim().split(/[,\s]+/);
  const out = items
    .map((v) => {
      const t = String(v).trim().toLowerCase();
      if (/^\d+$/.test(t)) { const k = Number(t); return k === 0 ? 7 : k; }
      return WEEKDAY_WORDS[t] || WEEKDAY_WORDS[t.slice(0, 3)] || null;
    })
    .filter((k) => k >= 1 && k <= 7);
  return [...new Set(out)].sort();
}

function newId() { return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`; }

/** Repeat label of an alarm, localized. */
function repeatLabel(repeat, lang) {
  return say(lang, REPEAT_KEY[repeat] || 'REPEAT_ONCE');
}

/** Does the alarm ring on this ISO weekday (1..7) and this date (when set)? */
function alarmHitsToday(alarm, isoWeekday, dateKey) {
  if (alarm.done) return false;
  if (alarm.date && alarm.date !== dateKey) return false;
  if (alarm.repeat === 'daily') return true;
  if (alarm.repeat === 'weekdays') {
    const days = normWeekdays(alarm.weekdays);
    return days.length ? days.includes(isoWeekday) : isoWeekday <= 5;
  }
  return true; // 'once' — the fired map keeps it from re-triggering
}

/** Weekday noun in the phrase language (ISO 1..7). */
function weekdayWord(iso, lang) {
  const names = {
    'en-GB': ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    'ru-RU': ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'],
    'es-ES': ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'],
    'de-DE': ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'],
    'pl-PL': ['poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota', 'niedziela'],
  }[LOCALES[lang] || 'en-GB'] || [];
  return names[(Number(iso) - 1) % 7] || '';
}

/** Build the weather message + data blob from a forecast response. */
function weatherResult(place, w, lang, days = 1) {
  const loc = `${place.name}${place.admin1 ? `, ${place.admin1}` : ''}${place.country ? ` (${place.country})` : ''}`;
  const cur = w.current || {};
  const head = say(lang, 'WEATHER_ABOVE', {
    place: loc,
    temp: Math.round(cur.temperature_2m),
    cond: (COND[lang] || COND.en)[conditionKey(cur.weather_code)],
    wind: Math.round(cur.wind_speed_10m || 0),
  });
  const daily = w.daily || {};
  const parts = [head];
  const rows = [];
  if (Array.isArray(daily.time)) {
    const todayKey = dateKeyOf(place.timezone || null);
    const start = Math.max(0, daily.time.indexOf(todayKey));
    const want = Math.min(Math.max(Number(days) || 1, 1), daily.time.length - start);
    for (let i = start; i < start + want; i++) {
      const nth = i - start;
      const due = duePhrase(lang, nth);
      parts.push(say(lang, 'WEATHER_DAY', {
        due,
        cond: (COND[lang] || COND.en)[conditionKey(daily.weather_code[i])],
        min: Math.round(daily.temperature_2m_min[i]),
        max: Math.round(daily.temperature_2m_max[i]),
        rain: daily.precipitation_probability_max && daily.precipitation_probability_max[i] != null
          ? daily.precipitation_probability_max[i] : '—',
      }));
      rows.push({
        date: daily.time[i],
        weekday: isoWeekdayOf(daily.time[i]),
        cond: conditionKey(daily.weather_code[i]),
        min: Math.round(daily.temperature_2m_min[i]),
        max: Math.round(daily.temperature_2m_max[i]),
        rain: daily.precipitation_probability_max ? daily.precipitation_probability_max[i] : null,
      });
    }
  }
  // inner parts lose their trailing period ('...km/h; today: ...')
  const clean = parts.map((t, i) => (t && i < parts.length - 1 ? t.replace(/\.$/, '') : t));
  return {
    success: true,
    message: clean.filter(Boolean).join('; '),
    data: {
      place: loc,
      timezone: place.timezone || null,
      current: cur.temperature_2m == null ? null : { temp: Math.round(cur.temperature_2m), feels: Math.round(cur.apparent_temperature), cond: conditionKey(cur.weather_code), wind: Math.round(cur.wind_speed_10m || 0) },
      days: rows,
    },
  };
}

/** Import text → person list; tolerant to CSV/;-/: separators and JSON. */
function parseImport(text) {
  const raw = String(text || '').trim();
  if (raw.startsWith('[') && raw.includes('}')) {
    try {
      const js = JSON.parse(raw);
      const arr = Array.isArray(js) ? js : null;
      if (arr) {
        const items = [];
        for (const it of arr) {
          const b = parseBirthday(it.date || it.birthday || it.born);
          if (it.name && b) items.push({ name: String(it.name).slice(0, 80), y: b.y, m: b.m, d: b.d });
        }
        return { json: true, items };
      }
    } catch { /* fall through to the plain-text parser */ }
  }
  const items = [];
  const re = /(\d{4}[-.]\d{1,2}[-.]\d{1,2}\.?|\d{1,2}[-.]\d{1,2}[-.]\d{2,4}\.?|\d{1,2}[-.]\d{1,2}\.?)/;
  for (const lineStr of raw.split(/\r?\n/)) {
    const line = lineStr.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(re);
    if (!m) continue;
    const b = parseBirthday(m[1]);
    if (!b) continue;
    let name = (line.slice(0, m.index) + line.slice(m.index + m[1].length))
      .replace(/[,;:]+/g, ' ').replace(/[#"'«»]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!name) continue;
    items.push({ name: name.slice(0, 80), y: b.y, m: b.m, d: b.d });
  }
  return { json: false, items };
}

class OrbitPlugin {
  constructor() {
    this.timer = null;
    this.factsCache = { at: 0, text: '' };
    this.holidayCache = new Map(); // `${cc}:${year}` → { at, rows }
    this.weatherCache = new Map(); // `${lat},${lon}:${days}` → { at, rows }
  }

  /** Lifecycle hook — starts the reminder scheduler in the core process. */
  warmup(ctx) {
    this.start(ctx);
  }

  start(ctx) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick(ctx).catch((err) => ctx.logger.warn(`orbit tick: ${err.message}`));
    }, TICK_MS);
    this.timer.unref?.();
    ctx.logger.info('orbit: reminder scheduler started');
  }

  /** One scheduler pass: alarms by minute, birthdays + holidays once a day. */
  async tick(ctx) {
    const store = readData(ctx);
    const tz = store.location ? store.location.timezone : null;
    const lang = store.notifyLang || 'en';
    const p = tzParts(tz);
    const dateKey = `${p.year}-${p.month}-${p.day}`;
    const minuteKey = `${dateKey} ${p.hour}:${p.minute}`;
    let dirty = false;

    // ---- alarms: exactly one fire per date + minute -----------------------
    for (const alarm of store.alarms || []) {
      if (alarm.time !== `${p.hour}:${p.minute}`) continue;
      if (!alarmHitsToday(alarm, p.weekdayISO, dateKey)) continue;
      if (store.fired[alarm.id] === minuteKey) continue;
      store.fired[alarm.id] = minuteKey;
      if (alarm.repeat === 'once') alarm.done = true;
      dirty = true;
      const message = alarm.label
        ? say(lang, 'ALARM_PUSH', { time: alarm.time, label: alarm.label })
        : say(lang, 'ALARM_PUSH_PLAIN', { time: alarm.time });
      // speak: true — smart speakers announce it; speaker — the targeted
      // device (a kitchen timer must not ring on the kid's speaker)
      ctx.publish('notify', { message, source: ctx.plugin, kind: 'alarm', speaker: alarm.speaker, speak: true });
      ctx.logger.info(`orbit: alarm fired ${alarm.time}${alarm.label ? ` (${alarm.label})` : ''}`);
    }
    // prune the fired map (only today's entries are meaningful)
    for (const [k, v] of Object.entries(store.fired)) {
      if (!v.startsWith(dateKey)) { delete store.fired[k]; dirty = true; }
    }

    // ---- daily reminders: birthdays, then next holidays --------------------
    if (Number(p.hour) >= REMINDER_HOUR) {
      if (store.checks.birthday !== dateKey && (store.birthdays || []).length) {
        store.checks.birthday = dateKey;
        dirty = true;
        const soon = upcomingBirthdays(store.birthdays, dateKey, (store.birthdays || []).length)
          .filter((b) => b.inDays > 0 && b.inDays <= 7);
        const todays = (store.birthdays || [])
          .map((b) => ({ ...b, inDays: birthdayDistance(b.y || Number(dateKey.slice(0, 4)), b.m, b.d, Number(dateKey.slice(0, 4)), dateKey).days }))
          .filter((b) => b.inDays === 0);
        if (todays.length) {
          ctx.publish('notify', { message: say(lang, 'BD_PUSH_TODAY', { list: todays.map((b) => b.name).join(', ') }), source: ctx.plugin, kind: 'birthday' });
        }
        if (soon.length) {
          ctx.publish('notify', { message: say(lang, 'BD_PUSH_SOON', { list: upcomingBirthdays(store.birthdays, dateKey, 30).filter((b) => b.inDays > 0 && b.inDays <= 7).map((b) => `${b.name} — ${inNPhrase(lang, b.inDays)}`).join(', ') }), source: ctx.plugin, kind: 'birthday' });
        }
      }
      if (store.checks.holiday !== dateKey && store.location && store.location.countryCode) {
        let first = null;
        try {
          const rows = await this.publicHolidays(store.location.countryCode, Number(p.year));
          first = rows
            .map((h) => ({ ...h, inDays: daysBetween(dateKey, h.date) }))
            .sort((a, b) => a.inDays - b.inDays)
            .find((h) => h.inDays >= 0 && h.inDays <= HOLIDAY_LEAD_DAYS) || null;
        } catch { /* holiday service down → no notice today */ }
        store.checks.holiday = dateKey;
        dirty = true;
        if (first) {
          ctx.publish('notify', {
            message: say(lang, 'HOLIDAY_PUSH', {
              name: first.localName || first.name,
              date: first.date,
              due: duePhrase(lang, first.inDays),
            }),
            source: ctx.plugin,
            kind: 'holiday',
          });
        }
      }
    }
    if (dirty) writeData(ctx, store);
  }

  /** An Open-Meteo endpoint result with a short per-key cache. */
  async cachedJson(cache, key, url, ttlMs) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.rows;
    const rows = await fetchJson(url);
    cache.set(key, { at: Date.now(), rows });
    return rows;
  }

  /** Public holidays for an ISO country code + year (6 h cache). */
  publicHolidays(cc, year) {
    return this.cachedJson(this.holidayCache, `${cc}:${year}`, `${HOLIDAYS_URL}/${Number(year)}/${String(cc).toUpperCase()}`, 6 * 3600000);
  }

  /** Weather forecast rows (15 min cache — the fallback calls this a lot). */
  weather(latitude, longitude, days) {
    const n = Math.min(Math.max(Number(days) || 3, 1), 7);
    return this.cachedJson(
      this.weatherCache,
      `${latitude},${longitude}:${n}`,
      `${FORECAST_URL}?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=${n}&timezone=auto`,
      15 * 60000,
    );
  }

  /** Geocode a place name → result rows. */
  static geocode(place, count = 5) {
    return fetchJson(`${GEOCODE_URL}?name=${encodeURIComponent(place)}&count=${count}&language=en&format=json`)
      .then((js) => js.results || []);
  }

  /** Best row for a query: the biggest population wins — "Moscow" RU over
   *  the Idaho town, "Moskva" (Tajik village has the exact name) over it. */
  static pickBest(results) {
    if (!results || !results.length) return null;
    return [...results].sort((a, b) => (b.population || 0) - (a.population || 0))[0];
  }

  /** Query normalization + best-hit selection for a named place: famous
   *  aliases first, then (for Cyrillic) transliteration/de-inflection
   *  candidates. Resolves to null when nothing matches (callers map that
   *  to GEO_FAIL). */
  static async resolvePlace(place) {
    const q = String(place || '').trim().replace(/\s+/g, ' ');
    if (!q) return null;
    const alias = PLACE_ALIASES[q.toLowerCase()];
    const candidates = alias ? [alias]
      : /[\u0400-\u04FF]/.test(q) ? cyrCandidates(q)
      : [q];
    let best = null;
    for (const cand of candidates) {
      try {
        const hit = OrbitPlugin.pickBest(await OrbitPlugin.geocode(cand, 10));
        if (hit && (!best || (hit.population || 0) > (best.population || 0))) best = hit;
      } catch { /* try the next candidate */ }
    }
    return best;
  }

  /** Reverse geocode coordinates → {name, admin1, country, country_code}
   *  (Nominatim is keyless; low call volume by design: only map picks). */
  static async reverseWay(lat, lon) {
    // Nominatim's usage policy wants an identifying UA + a browser-like Accept-Language
    const js = await fetchJson(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&zoom=12`, {
      timeoutMs: 15000,
      headers: {
        'user-agent': 'holai-orbit-plugin/1.0 (smart home assistant)',
        'accept-language': 'en',
      },
    });
    const a = (js && js.address) || {};
    const name = a.city || a.town || a.village || a.hamlet || a.municipality || a.suburb || a.county || js.name;
    if (!name && !a.country) return null;
    return {
      name: name || `${js.display_name || ''}`.split(',')[0] || null,
      admin1: a.state || a.region || a.province || null,
      country: a.country || null,
      country_code: a.country_code || null,
    };
  }

  /** The tool. */
  async execute(args, ctx) {
    try {
      const lang = (args.language && PHRASES[args.language]) ? args.language : 'en';
      switch (args?.action) {
        case 'status': return await this.status(args, ctx, lang);
        case 'facts': return await this.facts(ctx);
        case 'now': return this.nowAction(ctx, lang);
        case 'date': return this.dateAction(ctx, lang);
        case 'set_location': return await this.setLocation(args, ctx, lang);
        case 'weather': return await this.weatherAction(args, ctx, lang);
        case 'alarms': return this.alarmsAction(ctx, lang);
        case 'alarm_add': return this.alarmAdd(args, ctx, lang);
        case 'alarm_remove': return this.alarmRemove(args, ctx, lang);
        case 'birthdays': return this.birthdaysAction(ctx, lang);
        case 'birthday_add': return this.birthdayAdd(args, ctx, lang);
        case 'birthday_remove': return this.birthdayRemove(args, ctx, lang);
        case 'birthdays_import': return this.birthdaysImport(args, ctx, lang);
        case 'holidays': return await this.holidaysAction(args, ctx, lang);
        default: return { success: false, error: `unknown action "${args.action}"` };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** Snapshot for actions 'status' and the UI data endpoint. */
  async statusSnapshot(ctx, lang = 'en') {
    const store = readData(ctx);
    const tz = store.location ? store.location.timezone : null;
    const p = tzParts(tz);
    const dateKey = `${p.year}-${p.month}-${p.day}`;
    const snap = {
      location: store.location,
      time: `${p.hour}:${p.minute}`,
      date: dateKey,
      weekday: p.weekdayISO,
      alarms: (store.alarms || []).map((a) => ({ ...a, weekdays: a.weekdays ? normWeekdays(a.weekdays) : undefined })),
      birthdays: upcomingBirthdays(store.birthdays, dateKey),
      notifyLang: store.notifyLang || 'en',
      weather: null,
      nextHolidays: null,
    };
    if (store.location) {
      try {
        snap.weather = await this.weather(store.location.latitude, store.location.longitude, 3).then((w) => weatherResult(store.location, w, lang, 3));
      } catch { /* weather down → UI shows the fallback line */ }
      try {
        const rows = await this.publicHolidays(store.location.countryCode, Number(p.year));
        snap.nextHolidays = rows
          .map((h) => ({ ...h, inDays: daysBetween(dateKey, h.date) }))
          .sort((a, b) => a.inDays - b.inDays)
          .filter((h) => h.inDays >= 0)
          .slice(0, 8);
      } catch { /* holiday service down */ }
    }
    return snap;
  }

  async status(args, ctx, lang) {
    const data = await this.statusSnapshot(ctx, lang);
    const parts = [];
    if (data.location && data.weather) parts.push(data.weather.message);
    if (data.location) parts.push(say(lang, 'NOW', { date: data.date, time: data.time, weekday: weekdayWord(data.weekday, lang) }));
    if ((data.alarms || []).length) parts.push(`${say(lang, 'ALARMS_TITLE')} ${data.alarms.filter((a) => !a.done).map((a) => `${a.time} (${repeatLabel(a.repeat, lang)})`).join(', ')}`);
    const bd = (data.birthdays || []).filter((b) => b.inDays <= 7).slice(0, 4);
    if (bd.length) parts.push(`${say(lang, 'BD_TITLE')} ${bd.map((b) => `${b.name} ${duePhrase(lang, b.inDays)} (${b.nextKey})`).join(', ')}`);
    if (!parts.length) parts.push(say(lang, 'NO_LOCATION'));
    return { success: true, message: parts.filter(Boolean).join(' '), data };
  }

  /** The compact grounding line the chat fallback calls every turn. */
  async facts(ctx) {
    if (Date.now() - this.factsCache.at < FACTS_TTL_MS) {
      return { success: true, message: this.factsCache.text, data: { facts: this.factsCache.text } };
    }
    let text = '';
    try {
      const store = readData(ctx);
      const tz = store.location ? store.location.timezone : null;
      const p = tzParts(tz);
      const dateKey = `${p.year}-${p.month}-${p.day}`;
      const segs = [];
      segs.push(store.location
        ? `location: ${store.location.name}${store.location.admin1 ? `, ${store.location.admin1}` : ''}, ${store.location.country} (${store.location.timezone || 'server-local'})`
        : 'location: not set');
      segs.push(`local time: ${dateKey} ${p.hour}:${p.minute} ${weekdayWord(p.weekdayISO, 'en')}`);
      if (store.location) {
        try {
          const w = await this.weather(store.location.latitude, store.location.longitude, 3);
          const cur = w.current || {};
          if (cur.temperature_2m != null) {
            segs.push(`weather now: ${Math.round(cur.temperature_2m)}°C ${COND.en[conditionKey(cur.weather_code)]}, wind ${Math.round(cur.wind_speed_10m || 0)} km/h`);
          }
          const daily = w.daily || {};
          if (Array.isArray(daily.time)) {
            const start = Math.max(0, daily.time.indexOf(dateKey));
            const i = start;
            segs.push(`forecast today: ${COND.en[conditionKey(daily.weather_code[i])]} ${Math.round(daily.temperature_2m_min[i])}–${Math.round(daily.temperature_2m_max[i])}°C, rain ${daily.precipitation_probability_max && daily.precipitation_probability_max[i] != null ? daily.precipitation_probability_max[i] : '—'}%`);
          }
        } catch { /* weather down → the line is simply omitted */ }
      }
      const alarms = (store.alarms || []).filter((a) => !a.done);
      if (alarms.length) segs.push(`alarms: ${alarms.map((a) => `${a.time}${a.repeat === 'once' ? '' : ` (${a.repeat})`}`).join(', ')}`);
      const bd = upcomingBirthdays(store.birthdays, dateKey, 4).filter((b) => b.inDays <= 7);
      if (bd.length) segs.push(`birthdays in the next 7 days: ${bd.map((b) => `${b.name} in ${b.inDays} day(s) (${b.nextKey})`).join('; ')}`);
      if (store.location && store.location.countryCode) {
        try {
          const rows = await this.publicHolidays(store.location.countryCode, Number(p.year));
          const next = rows
            .map((h) => ({ ...h, inDays: daysBetween(dateKey, h.date) }))
            .filter((h) => h.inDays >= 0)
            .sort((a, b) => a.inDays - b.inDays)
            .slice(0, 2);
          if (next.length) {
            segs.push(`next public holidays (${store.location.countryCode}): ${next.map((h) => `${h.date} ${h.localName || h.name}${h.inDays === 0 ? ' (today)' : ` in ${h.inDays} day(s)`}`).join('; ')}`);
          }
        } catch { /* holiday service down */ }
      }
      text = segs.join('; ');
      this.factsCache = { at: Date.now(), text };
    } catch (err) {
      text = `orbit facts unavailable: ${err.message}`;
    }
    return { success: true, message: text, data: { facts: text } };
  }

  nowAction(ctx, lang) {
    const store = readData(ctx);
    const tz = store.location ? store.location.timezone : null;
    if (!tz) return { success: false, message: say(lang, 'NO_LOCATION') };
    const p = tzParts(tz);
    const now = new Date();
    const time = `${p.hour}:${p.minute}`;
    const message = say(lang, 'TIME', { time });
    return { success: true, message, data: { time, timezone: tz } };
  }

  dateAction(ctx, lang) {
    const store = readData(ctx);
    const tz = store.location ? store.location.timezone : null;
    if (!tz) return { success: false, message: say(lang, 'NO_LOCATION') };
    const p = tzParts(tz);
    const locale = LOCALES[lang] || 'en-GB';
    const now = new Date();
    const dParts = new Intl.DateTimeFormat(locale, { timeZone: tz, dateStyle: 'long' }).formatToParts(now);
    const date = dParts.map((x) => x.value).join('').trim();
    const weekday = new Intl.DateTimeFormat(locale, { timeZone: tz, weekday: 'long' }).format(now);
    const message = say(lang, 'DATE', { weekday, date });
    return { success: true, message, data: { date: `${p.year}-${p.month}-${p.day}`, weekday, timezone: tz } };
  }

  async setLocation(args, ctx, lang) {
    const lat = Number(args.latitude);
    const lon = Number(args.longitude);
    const byCoords = Number.isFinite(lat) && Number.isFinite(lon) && !args.place;
    if (!byCoords && !String(args.place || '').trim()) {
      return { success: false, error: 'action "set_location" requires "place" (or latitude + longitude from the map picker)' };
    }
    let hit;
    if (byCoords) {
      // coordinates come from the map picker / phone location → reverse
      // geocode gives the display name (Nominatim, keyless, low volume)
      hit = await OrbitPlugin.reverseWay(lat, lon);
      if (!hit) return { success: false, message: say(lang, 'GEO_FAIL', { place: `${lat.toFixed(3)}, ${lon.toFixed(3)}` }) };
      hit.latitude = lat;
      hit.longitude = lon;
    } else {
      const place = String(args.place).trim();
      try {
        hit = await OrbitPlugin.resolvePlace(place);
      } catch {
        return { success: false, message: say(lang, 'GEO_FAIL', { place }) };
      }
      if (!hit) return { success: false, message: say(lang, 'GEO_FAIL', { place }) };
    }
    let tz = hit.timezone || null;
    // the geocoding result may lack a timezone → ask the forecast service
    if (!tz) {
      try {
        tz = (await fetchJson(`${FORECAST_URL}?latitude=${hit.latitude}&longitude=${hit.longitude}&timezone=auto&forecast_days=1`)).timezone || null;
      } catch { tz = null; }
    }
    const store = readData(ctx);
    store.location = {
      name: hit.name,
      admin1: hit.admin1 || null,
      country: hit.country || null,
      countryCode: String(hit.country_code || '').toUpperCase() || null,
      latitude: hit.latitude,
      longitude: hit.longitude,
      timezone: tz,
    };
    writeData(ctx, store);
    ctx.publish('orbit.location', { place: store.location });
    this.factsCache = { at: 0, text: '' };
    return {
      success: true,
      message: say(lang, 'LOC_SET', {
        name: store.location.name,
        admin: store.location.admin1 ? `, ${store.location.admin1}` : '',
        country: store.location.country || '—',
        tz: store.location.timezone || 'server-local',
      }),
      data: { location: store.location },
    };
  }

  async weatherAction(args, ctx, lang) {
    const store = readData(ctx);
    let place = store.location;
    if (args.place) {
      // a named (non-home) place is geocoded on the fly, never persisted
      let hit;
      try {
        hit = await OrbitPlugin.resolvePlace(args.place);
      } catch {
        hit = null;
      }
      if (!hit) return { success: false, message: say(lang, 'GEO_FAIL', { place: args.place }) };
      place = {
        name: hit.name,
        admin1: hit.admin1 || null,
        country: hit.country || null,
        countryCode: String(hit.country_code || '').toUpperCase() || null,
        latitude: hit.latitude,
        longitude: hit.longitude,
        timezone: hit.timezone || null,
      };
    }
    if (!place) return { success: false, message: say(lang, 'NO_LOCATION') };
    try {
      const w = await this.weather(place.latitude, place.longitude, args.days);
      return weatherResult(place, w, lang, Number(args.days) || 3);
    } catch (err) {
      return { success: false, message: say(lang, 'FORECAST_FAIL', { error: err.message }) };
    }
  }

  alarmsAction(ctx, lang) {
    const store = readData(ctx);
    const alarms = store.alarms || [];
    if (!alarms.length) return { success: true, message: say(lang, 'ALARM_NONE'), data: { alarms: [] } };
    const lines = alarms.map((a) => {
      const tail = [];
      if (a.label) tail.push(`«${a.label}»`);
      if (a.date) tail.push(a.date);
      if (a.repeat === 'weekdays') tail.push(normWeekdays(a.weekdays).join(','));
      if (a.done) tail.push('done');
      return say(lang, 'ALARM_ITEM', { time: a.time, repeat: repeatLabel(a.repeat, lang), tail: tail.length ? ` — ${tail.join(' ')}` : '', id: a.id });
    });
    return { success: true, message: `${say(lang, 'ALARMS_TITLE')} ${lines.join(', ')}`, data: { alarms } };
  }

  alarmAdd(args, ctx, lang) {
    const store = readData(ctx);
    const tz = store.location ? store.location.timezone : null;
    let time;
    let date = null;
    const dur = parseDuration(args.in);
    if (dur != null && !parseTime(args.time)) {
      // relative alarm ("in 15 minutes"): resolve to an absolute wall-clock
      // time + date in the home timezone, always repeat 'once'
      const p = tzParts(tz, new Date(Date.now() + dur * 60000));
      time = `${p.hour}:${p.minute}`;
      date = `${p.year}-${p.month}-${p.day}`;
    } else {
      time = parseTime(args.time);
      if (!time) {
        const bad = args.time == null ? args.in : args.time;
        return { success: false, message: say(lang, 'ALARM_BAD_DURATION', { value: String(bad == null ? '' : bad) }) };
      }
      if (args.date === 'today' || args.date === 'tomorrow') {
        // the agent may pass the day in words — resolve by the home calendar
        date = dateKeyOf(tz, new Date(Date.now() + (args.date === 'tomorrow' ? 86400000 : 0)));
      } else if (args.date) {
        const d = parseBirthday(args.date);
        if (!d) return { success: false, message: say(lang, 'BD_BAD_DATE', { date: String(args.date) }) };
        const y = d.y == null ? Number(tzParts(tz).year) : d.y;
        date = `${y}-${pad(d.m)}-${pad(d.d)}`;
      }
    }
    const repeat = dur != null ? 'once' : (['once', 'daily', 'weekdays'].includes(args.repeat) ? args.repeat : 'once');
    // a dated 'once' alarm may not be scheduled in the past
    if (repeat === 'once' && date) {
      const nowParts = tzParts(tz);
      const nowKey = `${nowParts.year}-${nowParts.month}-${nowParts.day}`;
      if (`${date} ${time}` < `${nowKey} ${nowParts.hour}:${nowParts.minute}`) {
        return { success: false, message: say(lang, 'ALARM_IN_PAST', { date, time }) };
      }
    }
    const weekdays = normWeekdays(args.weekdays);
    const alarm = {
      id: newId(),
      time,
      date: date || undefined,
      label: String(args.label || '').trim().slice(0, 120) || null,
      // the smart speaker that announces this alarm at fire time
      // ("timer in the kitchen" → only the kitchen speaker plays it)
      speaker: String(args.speaker || '').trim().slice(0, 60) || undefined,
      repeat,
      weekdays: weekdays.length ? weekdays : undefined,
      createdAt: new Date().toISOString(),
      done: false,
    };
    store.alarms = (store.alarms || []).concat(alarm);
    writeData(ctx, store);
    ctx.publish('orbit.alarm', { alarm });
    const dateTail = date ? ` ${date}` : '';
    return { success: true, message: say(lang, 'ALARM_SET', { time, repeat: repeatLabel(repeat, lang) }) + dateTail, data: { alarm } };
  }

  alarmRemove(args, ctx, lang) {
    const store = readData(ctx);
    const before = (store.alarms || []).length;
    if (args.all) store.alarms = [];
    else if (args.id) store.alarms = (store.alarms || []).filter((a) => a.id !== String(args.id));
    const removed = before - (store.alarms || []).length;
    if (!removed) return { success: false, message: say(lang, 'ALARM_NONE') };
    writeData(ctx, store);
    return { success: true, message: say(lang, 'ALARM_REMOVED', { count: removed }), data: { alarms: store.alarms } };
  }

  birthdaysAction(ctx, lang) {
    const store = readData(ctx);
    const list = upcomingBirthdays(store.birthdays, dateKeyOf(store.location && store.location.timezone));
    // `noData` marks "the tool has nothing" — the pipeline's second chance
    // asks the AI provider for a general-knowledge answer (Pushkin is not in
    // the household list) instead of stopping at the empty phrase
    if (!list.length) return { success: true, message: say(lang, 'BD_EMPTY'), data: { birthdays: [], noData: true } };
    const lines = list.map((b) => `${b.name}${b.y ? ` (b. ${b.y})` : ''}: ${b.inDays === 0 ? say(lang, 'DUE_TODAY') : `${inNPhrase(lang, b.inDays)} (${b.nextKey})`}`);
    return { success: true, message: `${say(lang, 'BD_TITLE')} ${lines.join(', ')}`, data: { birthdays: list } };
  }

  birthdayAdd(args, ctx, lang) {
    const name = String(args.name || '').trim().slice(0, 80);
    const date = parseBirthday(args.date);
    if (!name || !date) {
      return { success: false, message: say(lang, 'BD_BAD_DATE', { date: String(args.date || '') }) };
    }
    const store = readData(ctx);
    store.birthdays = (store.birthdays || [])
      .filter((b) => b.name.toLowerCase() !== name.toLowerCase())
      .concat({ name, y: date.y, m: date.m, d: date.d });
    writeData(ctx, store);
    return {
      success: true,
      message: say(lang, 'BD_ADDED', { name, date: `${pad(date.m)}-${pad(date.d)}${date.y ? ` (${date.y})` : ''}` }),
      data: { birthday: { name, y: date.y, m: date.m, d: date.d } },
    };
  }

  birthdayRemove(args, ctx, lang) {
    const name = String(args.name || '').trim();
    const store = readData(ctx);
    const before = (store.birthdays || []).length;
    store.birthdays = before ? store.birthdays.filter((b) => b.name.toLowerCase() !== name.toLowerCase()) : [];
    const removed = before - store.birthdays.length;
    if (!removed) return { success: false, message: say(lang, 'BD_NOT_FOUND', { name }) };
    writeData(ctx, store);
    return { success: true, message: say(lang, 'BD_REMOVED', { name }), data: { count: removed } };
  }

  birthdaysImport(args, ctx, lang) {
    const { json, items } = parseImport(args.text);
    if (!items.length) {
      return { success: false, message: `${say(lang, 'IMPORT_EMPTY')}${json ? ' (JSON was detected but had no name+date rows)' : ''}` };
    }
    const store = readData(ctx);
    const existing = new Map((store.birthdays || []).map((b) => [b.name.toLowerCase(), b]));
    let ok = 0;
    const skipped = items.length;
    for (const it of items) {
      if (!it.m || !it.d || !it.name) continue;
      let y = it.y == null ? null : Number(it.y);
      if (y != null && y > 0 && y < 1000) y += y < 25 ? 2000 : 1900;
      existing.set(it.name.toLowerCase(), { name: it.name, y, m: it.m, d: it.d });
      ok++;
    }
    store.birthdays = [...existing.values()];
    writeData(ctx, store);
    return { success: true, message: say(lang, 'IMPORTED', { ok, total: items.length, skipped: skipped - ok }), data: { birthdays: store.birthdays } };
  }

  async holidaysAction(args, ctx, lang) {
    const store = readData(ctx);
    const year = Number(args.year) || Number(tzParts(store.location && store.location.timezone).year);
    const cc = String(args.country || (store.location && store.location.countryCode) || '').toUpperCase();
    if (!cc) return { success: false, message: say(lang, 'COUNTRY_FAIL') };
    try {
      const rows = await this.publicHolidays(cc, year);
      const shown = rows.slice(0, 40);
      const message = `${say(lang, 'HOLIDAYS_TITLE', { year, country: cc })} ${shown.map((h) => say(lang, 'HOLIDAY_ITEM', { date: h.date, name: h.localName || h.name })).join(', ')}`;
      return {
        success: true,
        message,
        data: { country: cc, year, holidays: rows.map((h) => ({ date: h.date, name: h.name, localName: h.localName, global: h.global })) },
      };
    } catch (err) {
      return { success: false, message: say(lang, 'HOLIDAY_FAIL', { error: err.message }) };
    }
  }

  // ------------------------------------------------------------ HTTP routes
  routes(ctx) {
    const wrap = (fn) => async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    };
    return [
      { method: 'GET', path: '/status', role: 'user', handler: wrap(async (req, res) => {
        res.json(await this.statusSnapshot(ctx, 'en'));
      }) },
      { method: 'GET', path: '/search', role: 'user', handler: wrap(async (req, res) => {
        const q = String(req.query.q || '').trim();
        if (q.length < 2) { res.json({ results: [] }); return; }
        res.json({ results: await OrbitPlugin.geocode(q) });
      }) },
      { method: 'POST', path: '/place', role: 'admin', handler: wrap(async (req, res) => {
        const b = req.body || {};
        const out = await this.setLocation({ place: b.place, latitude: b.latitude, longitude: b.longitude }, ctx, 'en');
        if (!out.success) { res.status(400).json(out); return; }
        res.json({ location: out.data.location, message: out.message });
      }) },
      { method: 'POST', path: '/alarm', role: 'admin', handler: wrap(async (req, res) => {
        const b = req.body || {};
        const out = this.alarmAdd({ time: b.time, label: b.label, repeat: b.repeat, weekdays: b.weekdays }, ctx, 'en');
        if (!out.success) { res.status(400).json(out); return; }
        res.json({ alarm: out.data.alarm });
      }) },
      { method: 'DELETE', path: '/alarm', role: 'admin', handler: wrap(async (req, res) => {
        const out = this.alarmRemove({ id: String(req.query.id || '').trim() || null, all: req.query.all === '1' }, ctx, 'en');
        if (!out.success) { res.status(400).json(out); return; }
        res.json({ ok: true });
      }) },
      { method: 'POST', path: '/birthday', role: 'admin', handler: wrap(async (req, res) => {
        const b = req.body || {};
        const out = this.birthdayAdd({ name: b.name, date: b.date }, ctx, 'en');
        if (!out.success) { res.status(400).json(out); return; }
        res.json({ ok: true });
      }) },
      { method: 'DELETE', path: '/birthday', role: 'admin', handler: wrap(async (req, res) => {
        const out = this.birthdayRemove({ name: decodeURIComponent(String(req.query.name || '')) }, ctx, 'en');
        if (!out.success) { res.status(400).json(out); return; }
        res.json({ ok: true });
      }) },
      { method: 'POST', path: '/birthdays/import', role: 'admin', handler: wrap(async (req, res) => {
        const out = this.birthdaysImport({ text: (req.body || {}).text }, ctx, 'en');
        if (!out.success) { res.status(400).json(out); return; }
        res.json({ ok: true, message: out.message, birthdays: out.data.birthdays });
      }) },
      { method: 'POST', path: '/notify-lang', role: 'admin', handler: wrap(async (req, res) => {
        const lang = (req.body || {}).lang;
        if (!PHRASES[lang]) { res.status(400).json({ error: 'unsupported language' }); return; }
        const store = readData(ctx);
        store.notifyLang = lang;
        writeData(ctx, store);
        res.json({ ok: true, notifyLang: lang });
      }) },
    ];
  }
}

module.exports = new OrbitPlugin();
