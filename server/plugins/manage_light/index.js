const { exec } = require('child_process');

/** THE LOCALIZATION RULE: the core injects the pipeline language into every
 *  tool call (docs/plugins-api.md); the message quotes say() in it (en is
 *  the fallback). */
const PHRASES = {
  en: { LIGHT_DONE: 'The lighting in the room "{room}" has changed to mode {action} successfully.' },
  ru: { LIGHT_DONE: 'Освещение в комнате «{room}» переключено в режим «{action}».' },
  es: { LIGHT_DONE: 'La iluminación de la habitación «{room}» cambió al modo «{action}».' },
  de: { LIGHT_DONE: 'Die Beleuchtung im Raum „{room}“ wurde in den Modus „{action}“ geschaltet.' },
  pl: { LIGHT_DONE: 'Oświetlenie w pokoju „{room}” zostało przełączone w tryb „{action}”.' },
  fr: { LIGHT_DONE: "L'éclairage de la pièce « {room} » est passé en mode « {action} »." },
  nl: { LIGHT_DONE: 'De verlichting in de ruimte "{room}" is overgeschakeld naar modus "{action}".' },
};

function say(lang, key, vars = {}) {
  let s = (PHRASES[lang] && PHRASES[lang][key]) || PHRASES.en[key] || key;
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(v);
  return s;
}

class LightPlugin {
  constructor() {
    this.state = {}; // in-memory room -> action map
  }

  // The main method, called from the AI agent.
  async execute(args, ctx) {
    const { room, action } = args;
    const lang = (args.language && PHRASES[args.language]) ? args.language : 'en';
    try {
      if (!/^[\w\s-]+$/.test(room)) {
        return { success: false, error: 'invalid room name' };
      }

      ctx.logger.log(`the lighting in the room ${room} -> ${action}`);

      // AI permission gate (docs/architecture.md "AI permissions & consent"):
      // actuation on the resolved room asks the user (allow / ask each
      // time / deny, per user + room); ctx.confirm is absent on cores
      // without the gate and the call then behaves as before. Plugin
      // pseudouser calls (a scenario cascade) are the user's own will —
      // no gate (ctx.aiCall is false).
      if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: `light:${room}`, name: `${room} light` });

      // Optional integration with external software (child_process),
      // configured through an env variable in the Admin Dashboard.
      const result = await this.runExternalScript(room, action, ctx);

      this.state[room] = action;
      return {
        success: true,
        message: say(lang, 'LIGHT_DONE', { room, action }),
        data: result,
      };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  // Method for integration with external software (child_process).
  runExternalScript(room, action, ctx) {
    const cli = ctx.env.LIGHTS_CLI; // e.g. path to a zigbee-cli executable
    if (!cli) {
      return Promise.resolve('simulated (set the LIGHTS_CLI env variable to control real hardware)');
    }
    return new Promise((resolve, reject) => {
      exec(`${cli} --device ${room}_light --cmd ${action}`, { windowsHide: true }, (error, stdout, stderr) => {
        if (error) return reject(error);
        resolve(stdout.trim());
      });
    });
  }

  // Optional health hook used by the update lifecycle.
  async health() {
    return true;
  }
}

module.exports = new LightPlugin();
