/**
 * Robôs óbvios pelo User-Agent: não entram na contagem de visitas. Navegadores de aplicativo
 * (Instagram, Facebook) são pessoas e contam. Não filtra envio de formulário.
 */
const ROBOT = /(?<!cu)bot\b|(?<!cu)bot[/;_-]|crawl|spider|slurp|headless|lighthouse|pagespeed|facebookexternalhit|preview|curl\/|wget\/|python-|node-fetch|axios\/|go-http-client|okhttp|java\/|phantomjs|puppeteer|playwright|pingdom|uptime/i;
export const isObviousRobot = (userAgent: string | null | undefined) => !userAgent?.trim() || ROBOT.test(userAgent);
