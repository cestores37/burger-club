// Everything that talks to Google Maps directly: loading it, place search,
// and address lookup. The map and pins themselves are drawn in app.js.
import { GOOGLE_MAPS_API_KEY } from './maps-config.js';

// Greater NYC metro area (all five boroughs + nearby NJ/LI)
const NYC_BOUNDS = { west: -74.35, south: 40.45, east: -73.55, north: 41.05 };

let loadPromise = null;
let sessionToken = null; // groups one search's keystrokes + pick into a single billed session

export function loadGoogleMaps() {
  if (loadPromise) return loadPromise;
  loadPromise = new Promise((resolve, reject) => {
    if (!GOOGLE_MAPS_API_KEY || GOOGLE_MAPS_API_KEY.startsWith('PASTE_')) {
      reject(new Error('No Google Maps key yet. Add one in js/maps-config.js.'));
      return;
    }
    window.__burgerMapsReady = () => resolve(window.google.maps);
    const script = document.createElement('script');
    script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
      key: GOOGLE_MAPS_API_KEY, v: 'weekly', loading: 'async', callback: '__burgerMapsReady'
    });
    script.async = true;
    script.onerror = () => reject(new Error("Couldn't reach Google Maps. Check your connection and reload."));
    document.head.appendChild(script);
  });
  return loadPromise;
}

const tidyAddress = (address) => (address || '').replace(/, USA$/, '');

// Returns [{ name, address, getDetails() }]. getDetails() looks up the full
// address and coordinates, so it's only called for the place that gets picked.
export async function searchPlaces(input) {
  const maps = await loadGoogleMaps();
  const { AutocompleteSuggestion, AutocompleteSessionToken } = await maps.importLibrary('places');
  sessionToken ??= new AutocompleteSessionToken();
  const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
    input, sessionToken, locationRestriction: NYC_BOUNDS
  });
  return suggestions.filter(s => s.placePrediction).map(({ placePrediction: p }) => ({
    name: p.mainText?.text || p.text.text,
    address: tidyAddress(p.secondaryText?.text),
    async getDetails() {
      sessionToken = null; // picking a place ends the session
      const place = p.toPlace();
      await place.fetchFields({ fields: ['location', 'formattedAddress'] });
      return {
        address: tidyAddress(place.formattedAddress),
        lat: place.location.lat(),
        lng: place.location.lng(),
        placeId: p.placeId
      };
    }
  }));
}

// For addresses typed by hand. Returns { lat, lng, placeId }, or null if there's no match.
export async function findAddress(address) {
  const maps = await loadGoogleMaps();
  const { Place } = await maps.importLibrary('places');
  const { places } = await Place.searchByText({
    textQuery: address, fields: ['location'], locationBias: NYC_BOUNDS, maxResultCount: 1
  });
  if (!places.length) return null;
  const { location, id } = places[0];
  return { lat: location.lat(), lng: location.lng(), placeId: id };
}
