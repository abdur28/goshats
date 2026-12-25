// The phone can start the app without any screen just to deliver a location, so
// the task has to exist before the router (and its screens) are loaded.
import "./lib/location-task";
import "expo-router/entry";
