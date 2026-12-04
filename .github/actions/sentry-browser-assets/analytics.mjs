function enableSiteAnalytics(measurementId, productionHosts) {
  const { hostname, protocol, origin } = window.location;
  if (protocol !== "https:" || !productionHosts.includes(hostname)) return;

  const preference = `analytics-consent:${measurementId}`;
  const disabled = `ga-disable-${measurementId}`;
  const page = { page_location: origin + "/", page_referrer: "", page_title: hostname };
  let allowed = false;
  let loaded = false;

  try {
    allowed = window.localStorage.getItem(preference) === "granted";
  } catch {
    // Visitors can still grant consent for this page when storage is unavailable.
  }
  window[disabled] = !allowed;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "site-analytics-preference";
  const portuguese = document.documentElement.lang.toLowerCase().startsWith("pt");

  function updateButton() {
    button.setAttribute("aria-pressed", String(allowed));
    button.textContent = portuguese ? "Permitir Google Analytics" : "Allow Google Analytics";
  }

  function loadTag() {
    if (loaded) return;
    loaded = true;
    window.dataLayer ??= [];
    window.gtag ??= function () { window.dataLayer.push(arguments); };
    window.gtag("consent", "default", {
      analytics_storage: "granted",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });
    window.gtag("js", new Date());
    window.gtag("config", measurementId, {
      ...page,
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    });
    window.gtag("event", "page_view", { ...page, send_to: measurementId });
    const script = document.createElement("script");
    script.async = true;
    script.referrerPolicy = "no-referrer";
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
    document.head.append(script);
  }

  function mountPreference() {
    if (document.querySelector(".site-analytics-preference")) return;
    updateButton();
    button.addEventListener("click", () => {
      allowed = !allowed;
      window[disabled] = !allowed;
      try {
        window.localStorage.setItem(preference, allowed ? "granted" : "denied");
      } catch {
        // The current page honors the choice even if the browser cannot save it.
      }
      updateButton();
      if (allowed && !loaded) loadTag();
      else if (loaded) {
        window.gtag("consent", "update", { analytics_storage: allowed ? "granted" : "denied" });
      }
    });
    (document.querySelector("footer") ?? document.body).append(button);
    if (allowed) loadTag();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountPreference, { once: true });
  } else {
    mountPreference();
  }
}

export function analyticsBootstrap(measurementId, productionHosts) {
  if (!measurementId) return "";
  if (!/^G-[A-Z0-9]{8,16}$/.test(measurementId)
      || !Array.isArray(productionHosts) || productionHosts.length === 0
      || !productionHosts.every((host) => typeof host === "string" && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host))) {
    throw new Error("Invalid production GA4 settings");
  }
  return `\n;(${enableSiteAnalytics.toString()})(${JSON.stringify(measurementId)}, ${JSON.stringify(productionHosts)});\n`;
}
