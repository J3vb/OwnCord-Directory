// What a listing may hold. The same limits and choices are in the OwnCord server (Server/service/discovery.go);
// a client checks the list against them again.
export const SCHEMA_VERSION = 1;
export const MIN_PROTOCOL_EPOCH = 2;
export const MAX_NAME_BYTES = 100;
export const MAX_DESCRIPTION = 300;
export const MAX_TAGS = 5;
export const MAX_LANGUAGES = 3;
export const MAX_LIST_BYTES = 1_000_000;
export const REMOVE_AFTER_DAYS = 14;
export const MAX_OPEN_APPLICATIONS = 3;

export const TAGS =
  "gaming community friends roleplay esports streaming music art movies-tv anime books technology programming science education language-learning sports hobbies".split(
    " ",
  );
export const REGIONS = ["", "EU", "NA", "SA", "AS", "OC", "AF"];
export const REGISTRATION = ["open", "approval"];
export const STATUS = ["online", "offline", "hidden"];
