
const form = document.getElementById("searchForm");
const featureInput = document.getElementById("feature");
const cityInput = document.getElementById("city");
const postcodeInput = document.getElementById("postcode");
const searchButton = document.getElementById("searchButton");
const results = document.getElementById("results");
const resultCount = document.getElementById("resultCount");
const message = document.getElementById("message");

const NOMINATIM = "https://nominatim.openstreetmap.org/search";

const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter"
];

let markers = [];
let searchRunning = false;

// Prüfen, ob alle benötigten HTML-Elemente existieren
if (
  !form ||
  !featureInput ||
  !cityInput ||
  !postcodeInput ||
  !searchButton ||
  !results ||
  !resultCount ||
  !message
) {
  console.error("AddressFinder: Ein benötigtes HTML-Element fehlt.");
}

// --------------------------------------------------
// KARTE
// --------------------------------------------------

const map = L.map("map", {
  zoomControl: true
}).setView([47.726, 10.315], 12);

const satelliteLayer = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  {
    attribution: "Tiles © Esri",
    maxZoom: 19
  }
);

const streetLayer = L.tileLayer(
  "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
  {
    attribution: "© OpenStreetMap contributors",
    maxZoom: 19
  }
);

satelliteLayer.addTo(map);

L.control.layers({
  "Satellitenbilder": satelliteLayer,
  "Straßenkarte": streetLayer
}).addTo(map);

// --------------------------------------------------
// HILFSFUNKTIONEN
// --------------------------------------------------

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function showMessage(text, type = "") {
  message.textContent = text;
  message.className = "message " + type;
}

function clearMarkers() {
  markers.forEach(marker => map.removeLayer(marker));
  markers = [];
}

function getCoordinates(element) {
  if (element.lat != null && element.lon != null) {
    return [Number(element.lat), Number(element.lon)];
  }

  if (element.center) {
    return [
      Number(element.center.lat),
      Number(element.center.lon)
    ];
  }

  return null;
}

function getAddress(tags) {
  const street = tags["addr:street"];
  const number = tags["addr:housenumber"];

  if (street && number) {
    return `${street} ${number}`;
  }

  if (street) return street;

  return "Keine vollständige Adresse hinterlegt";
}

function isPublicOrCommercial(tags) {
  const allowedBuildings = [
    "commercial",
    "retail",
    "industrial",
    "church",
    "school",
    "hospital",
    "public",
    "government",
    "university",
    "civic",
    "hotel",
    "warehouse",
    "office"
  ];

  const publicAmenities = [
    "school",
    "hospital",
    "place_of_worship",
    "library",
    "townhall",
    "theatre",
    "museum",
    "community_centre"
  ];

  return (
    allowedBuildings.includes(tags.building) ||
    publicAmenities.includes(tags.amenity) ||
    Boolean(tags.shop) ||
    Boolean(tags.office) ||
    Boolean(tags.tourism)
  );
}

// --------------------------------------------------
// STADT SUCHEN
// --------------------------------------------------

async function findCity(city, postcode) {
  const query = [city, postcode, "Deutschland"]
    .filter(Boolean)
    .join(", ");

  const url = new URL(NOMINATIM);

  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");
  url.searchParams.set("addressdetails", "1");

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error("Die Stadtsuche ist momentan nicht erreichbar.");
  }

  const data = await response.json();

  if (!data.length) {
    throw new Error("Die Stadt oder Postleitzahl wurde nicht gefunden.");
  }

  return data[0];
}

// --------------------------------------------------
// ÖFFENTLICHE UND GEWERBLICHE STANDORTE SUCHEN
// --------------------------------------------------

async function findCandidates(bounds) {
  const south = Number(bounds[0]);
  const north = Number(bounds[1]);
  const west = Number(bounds[2]);
  const east = Number(bounds[3]);

  const bbox = `${south},${west},${north},${east}`;

  const query = `
    [out:json][timeout:35];
    (
      nwr["building"~"^(commercial|retail|industrial|church|school|hospital|public|government|university|civic|hotel|warehouse|office)$"](${bbox});
      nwr["amenity"~"^(school|hospital|place_of_worship|library|townhall|theatre|museum|community_centre)$"](${bbox});
      nwr["shop"](${bbox});
      nwr["office"](${bbox});
      nwr["tourism"](${bbox});
    );
    out center tags;
  `;

  let lastError;

  for (const endpoint of OVERPASS) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: "data=" + encodeURIComponent(query)
      });

      if (!response.ok) {
        throw new Error("Kartendaten momentan nicht verfügbar.");
      }

      const data = await response.json();
      return data.elements || [];

    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("Die Standortsuche ist fehlgeschlagen.");
}

// --------------------------------------------------
// TREFFER ANZEIGEN
// --------------------------------------------------

function renderCandidates(elements, postcode) {
  clearMarkers();

  const unique = new Map();

  for (const element of elements) {
    const tags = element.tags || {};

    if (!isPublicOrCommercial(tags)) continue;

    if (
      postcode &&
      tags["addr:postcode"] &&
      tags["addr:postcode"] !== postcode
    ) {
      continue;
    }

    const coordinates = getCoordinates(element);

    if (!coordinates) continue;

    const id = `${element.type}-${element.id}`;

    if (!unique.has(id)) {
      unique.set(id, {
        tags,
        coordinates
      });
    }
  }

  const candidates = Array.from(unique.values());

  results.innerHTML = "";

  if (!candidates.length) {
    results.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">⌖</div>
        <h3>Keine passenden Kartendaten</h3>
        <p>Versuche eine andere Stadt oder Postleitzahl.</p>
      </div>
    `;

    resultCount.textContent = "0 Kandidaten";
    return;
  }

  const group = [];

  candidates.slice(0, 100).forEach(candidate => {
    const tags = candidate.tags;
    const coordinates = candidate.coordinates;

    const name = tags.name || tags.brand || "Unbenannter Standort";
    const address = getAddress(tags);

    const marker = L.circleMarker(coordinates, {
      radius: 7,
      color: "#91b5ff",
      fillColor: "#3979e7",
      fillOpacity: 0.9,
      weight: 2
    }).addTo(map);

    marker.bindPopup(`
      <strong>${escapeHTML(name)}</strong><br>
      ${escapeHTML(address)}<br>
      <small>Öffentlicher oder gewerblicher Standort</small>
    `);

    markers.push(marker);

    const card = document.createElement("article");
    card.className = "result-card";

    card.innerHTML = `
      <h3>${escapeHTML(name)}</h3>
      <p>${escapeHTML(address)}</p>
      <p>Standortkandidat · Bildprüfung ausstehend</p>
    `;

    card.style.cursor = "pointer";

    card.addEventListener("click", () => {
      map.setView(coordinates, 18);
      marker.openPopup();
    });

    group.push(card);
  });

  group.forEach(card => results.appendChild(card));

  resultCount.textContent = `${group.length} Kandidaten`;

  const mapBounds = L.latLngBounds(
    candidates.slice(0, 100).map(item => item.coordinates)
  );

  if (mapBounds.isValid()) {
    map.fitBounds(mapBounds, {
      padding: [35, 35]
    });
  }
}

// --------------------------------------------------
// SUCHE STARTEN
// --------------------------------------------------

if (form) {
  form.addEventListener("submit", async event => {
    event.preventDefault();

    if (searchRunning) return;

    const feature = featureInput.value.trim();
    const city = cityInput.value.trim();
    const postcode = postcodeInput.value.trim();

    if (!feature || !city) {
      showMessage("Bitte Merkmal und Stadt eingeben.");
      return;
    }

    if (postcode && !/^[0-9A-Za-z -]{3,10}$/.test(postcode)) {
      showMessage("Bitte eine gültige Postleitzahl eingeben.");
      return;
    }

    searchRunning = true;

    searchButton.disabled = true;
    searchButton.textContent = "Suche läuft ...";

    results.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">⌖</div>
        <h3>Standorte werden gesucht</h3>
        <p>Geografische Kartendaten werden abgefragt.</p>
      </div>
    `;

    resultCount.textContent = "Suche läuft";

    clearMarkers();

    try {
      showMessage("Schritt 1/2: Stadt wird gesucht ...");

      const location = await findCity(city, postcode);

      const lat = Number(location.lat);
      const lon = Number(location.lon);

      map.setView([lat, lon], 13);

      showMessage(
        "Schritt 2/2: Öffentliche und gewerbliche Standorte werden gesucht ..."
      );

      const bounds = location.boundingbox.map(Number);

      const elements = await findCandidates(bounds);

      renderCandidates(elements, postcode);

      showMessage(
        `Geografische Suche für ${city} abgeschlossen. ` +
        `Gesuchtes Merkmal: ${feature}. ` +
        "Eine visuelle KI-Bildprüfung ist noch nicht integriert."
      );

    } catch (error) {
      console.error("AddressFinder-Suchfehler:", error);

      results.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">!</div>
          <h3>Suche nicht möglich</h3>
          <p>${escapeHTML(error.message)}</p>
        </div>
      `;

      resultCount.textContent = "0 Ergebnisse";
      showMessage("Bitte versuche es später erneut.");

    } finally {
      searchRunning = false;

      searchButton.disabled = false;
      searchButton.innerHTML = "<span>⌕</span> Suche vorbereiten";
    }
  });
}
