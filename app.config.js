const fs = require("fs");
const path = require("path");
const appJson = require("./app.json");

function readEnvValue(name) {
  if (process.env[name]) {
    return process.env[name];
  }

  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) {
    return undefined;
  }

  const env = fs.readFileSync(envPath, "utf8");
  const line = env
    .split(/\r?\n/)
    .find((entry) => entry.trim().startsWith(`${name}=`));

  return line?.split("=").slice(1).join("=").trim();
}

const googleMapsApiKey = readEnvValue("EXPO_PUBLIC_GOOGLE_MAPS_API_KEY");

module.exports = {
  ...appJson.expo,
  android: {
    ...appJson.expo.android,
    ...(googleMapsApiKey
      ? {
          config: {
            ...appJson.expo.android?.config,
            googleMaps: {
              ...appJson.expo.android?.config?.googleMaps,
              apiKey: googleMapsApiKey,
            },
          },
        }
      : {}),
  },
};
