// Einstellungen für den Verkauf, das Impressum und den Datenschutz.
// Diese Datei kannst du direkt auf GitHub bearbeiten: Datei öffnen → Stift-Symbol → ändern → "Commit changes".
// Wichtig: Text immer zwischen den Anführungszeichen lassen und die Kommas am Zeilenende nicht löschen.
window.QUIZ_CONFIG = {
  // Bestell-Link von Digistore24 (in Digistore24 unter Produkt → "Bestellformular" / "Links"),
  // z. B. "https://www.digistore24.com/product/123456". Solange er leer ist, zeigt die App keinen Kaufen-Knopf.
  shopUrl: "",
  // Preis, wie er auf dem Knopf steht
  price: "3,99 €",

  // Freiwillige Spende: dein PayPal.me-Link, z. B. "https://paypal.me/deinname" (leer = kein Spenden-Knopf).
  // Die Spende schaltet in der App nichts frei.
  donateUrl: "https://paypal.me/Ralli87",
  donateMin: "1 €",

  // Angaben für Impressum und Datenschutzerklärung (Pflicht, bevor du verkaufst)
  owner: {
    name: "Masternak", // Vor- und Nachname (bzw. Firmenname)
    street: "",        // Straße und Hausnummer (ladungsfähige Anschrift, kein Postfach)
    city: "04838 Jesewitz", // Postleitzahl und Ort
    country: "Deutschland",
    email: "quizpartykeyuser@gmail.com", // E-Mail-Adresse für Anfragen
    phone: "",         // Telefonnummer (oder leer lassen, wenn du ein Kontaktformular hast)
    vatId: ""          // Umsatzsteuer-ID, falls vorhanden; als Kleinunternehmer meist leer
  },

  // Lizenznummern, die nicht mehr gelten sollen, z. B. wenn ein Schlüssel öffentlich geteilt wurde.
  // Die Nummer steht in der App bei "Pro ist freigeschaltet (Lizenz XXXX-XXXX-XXXX)". Beispiel: ["1A2B-3C4D-5E6F"]
  revoked: []
};
