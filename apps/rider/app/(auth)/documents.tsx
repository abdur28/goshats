import { StatusBar } from "expo-status-bar";
import Documents from "../(root)/profile/documents";

// Riders can send their documents while their application is being reviewed.
export default function ApplicationDocumentsScreen() {
  return (
    <>
      {/* The pages behind this one have a dark header and white icons. */}
      <StatusBar style="dark" />
      <Documents />
    </>
  );
}
