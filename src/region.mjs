// region-policy.ts: DevEco Code refuses its models from these time zones.
// The list is the official client's own, including the Russian and Central
// Asian zones it groups with Europe.

const EUROPEAN_TIMEZONES = new Set([
  "Atlantic/Azores", "Atlantic/Canary", "Atlantic/Faroe", "Atlantic/Faeroe", "Atlantic/Madeira", "Atlantic/Reykjavik",
  "Arctic/Longyearbyen", "Atlantic/Jan_Mayen", "Africa/Ceuta", "Asia/Nicosia", "Asia/Famagusta", "America/Cayenne",
  "America/Guadeloupe", "America/Marigot", "America/Martinique", "America/Miquelon", "America/St_Barthelemy",
  "Indian/Kerguelen", "Indian/Mayotte", "Indian/Reunion", "Pacific/Gambier", "Pacific/Marquesas", "Pacific/Noumea",
  "Pacific/Tahiti", "Pacific/Wallis", "Antarctica/DumontDUrville", "America/Danmarkshavn", "America/Nuuk",
  "America/Godthab", "America/Scoresbysund", "America/Thule", "America/Aruba", "America/Curacao", "America/Kralendijk",
  "America/Lower_Princes", "America/Anguilla", "America/Cayman", "America/Grand_Turk", "America/Montserrat",
  "America/Tortola", "Atlantic/Bermuda", "Atlantic/South_Georgia", "Atlantic/Stanley", "Atlantic/St_Helena",
  "Indian/Chagos", "Pacific/Pitcairn", "Antarctica/Rothera", "Antarctica/Troll", "Asia/Yerevan", "Asia/Baku",
  "Asia/Tbilisi", "Asia/Almaty", "Asia/Aqtau", "Asia/Aqtobe", "Asia/Atyrau", "Asia/Oral", "Asia/Qostanay",
  "Asia/Qyzylorda", "Asia/Anadyr", "Asia/Barnaul", "Asia/Chita", "Asia/Irkutsk", "Asia/Kamchatka", "Asia/Khandyga",
  "Asia/Krasnoyarsk", "Asia/Magadan", "Asia/Novokuznetsk", "Asia/Novosibirsk", "Asia/Omsk", "Asia/Sakhalin",
  "Asia/Srednekolymsk", "Asia/Tomsk", "Asia/Ust-Nera", "Asia/Vladivostok", "Asia/Yakutsk", "Asia/Yekaterinburg",
  "CET", "EET", "WET", "MET", "GB", "GB-Eire", "Eire", "Iceland", "Poland", "Portugal", "Turkey", "Asia/Istanbul", "W-SU",
])

export function europeanTimezone(tz) {
  return typeof tz === "string" && (tz.startsWith("Europe/") || EUROPEAN_TIMEZONES.has(tz))
}

export function localTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}
