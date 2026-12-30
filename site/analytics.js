// The same Google Analytics stream as timb.dev and plans.timb.dev; the hostname tells them apart.
// Ad storage stays off, and nothing loads on local or preview addresses.
const MEASUREMENT_ID = 'G-PFRXGGQGWT';

if (location.hostname === 'orbit.timb.dev') {
  window.dataLayer = window.dataLayer || [];
  const gtag = function () {
    // Google's tag only reads real arguments objects from the queue, not arrays.
    window.dataLayer.push(arguments);
  };
  gtag('consent', 'default', {
    analytics_storage: 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  gtag('js', new Date());
  gtag('config', MEASUREMENT_ID, {
    cookie_domain: location.hostname,
    cookie_prefix: 'orbit',
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });

  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link || link.host === location.host) return;
    gtag('event', 'outbound_click', {
      link_label: link.textContent.trim(),
      link_url: link.href,
      link_type: link.host === 'github.com' ? 'github' : 'website',
    });
  });

  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
  document.head.append(script);
}
