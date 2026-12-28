// Firebase web app settings. They identify the project and are safe to publish;
// firestore.rules protects the data. Set this to null to run without accounts.
export const firebaseConfig = {
  apiKey: 'AIzaSyB0CPKsLTsgqifPdAf8T3EwH_eVuiy-ins',
  authDomain: 'tallyroam.firebaseapp.com',
  projectId: 'tallyroam',
  storageBucket: 'tallyroam.firebasestorage.app',
  messagingSenderId: '1013128805023',
  appId: '1:1013128805023:web:4b5894a8d8e78e8372c0aa',
};

// For development against the Firebase emulators only:
// { auth: 'http://127.0.0.1:9099', firestore: ['127.0.0.1', 8085] }
export const emulators = null;
