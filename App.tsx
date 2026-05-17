import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Button,
  Dimensions,
  FlatList,
  Image,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { WebView, WebViewMessageEvent } from "react-native-webview";
import { decode } from "base64-arraybuffer";
import { supabase } from "./lib/supabase";

type Coordinates = {
  latitude: number;
  longitude: number;
};

type PhotoRecord = {
  id: number;
  image_url: string;
  latitude: number;
  longitude: number;
  created_at: string;
};

const { height } = Dimensions.get("window");
const REQUEST_TIMEOUT_MS = 30000;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

const formatCoordinate = (coordinate: Coordinates): string =>
  `Latitude: ${coordinate.latitude.toFixed(6)}\nLongitude: ${coordinate.longitude.toFixed(6)}`;

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  return "Something went wrong.";
};

const withTimeout = async <T,>(
  promise: PromiseLike<T>,
  actionName: string,
  timeoutMessage?: string
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(
        new Error(
          timeoutMessage ??
            `${actionName} terlalu lama merespons. Periksa koneksi internet, URL Supabase, bucket Storage, dan policy Supabase.`
        )
      );
    }, REQUEST_TIMEOUT_MS);
  });

  try {
    return await Promise.race([Promise.resolve(promise), timeout]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

const createMapHtml = (coordinate: Coordinates): string => `
<!DOCTYPE html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
    <link
      rel="stylesheet"
      href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"
      integrity="sha256-p4NxAoJBhIINfQdP7p7j2JZruwS2U3i0lZwN2rXr1w="
      crossorigin=""
    />
    <style>
      html, body, #map {
        height: 100%;
        margin: 0;
        padding: 0;
      }
      .leaflet-control-attribution {
        font-size: 10px;
      }
    </style>
  </head>
  <body>
    <div id="map"></div>
    <script
      src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"
      integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo="
      crossorigin=""
    ></script>
    <script>
      const start = [${coordinate.latitude}, ${coordinate.longitude}];
      const map = L.map("map", { zoomControl: true }).setView(start, 16);

      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors"
      }).addTo(map);

      const marker = L.marker(start, { draggable: true }).addTo(map);

      function sendCoordinate(latlng) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          latitude: latlng.lat,
          longitude: latlng.lng
        }));
      }

      map.on("click", (event) => {
        marker.setLatLng(event.latlng);
        sendCoordinate(event.latlng);
      });

      marker.on("dragend", () => {
        sendCoordinate(marker.getLatLng());
      });
    </script>
  </body>
</html>
`;

export default function App() {
  const [location, setLocation] = useState<Coordinates | null>(null);
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [uploading, setUploading] = useState(false);
  const [loadingLocation, setLoadingLocation] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);

  // ── Fetch saved photos from Supabase ──────────────────────────
  const fetchPhotos = async () => {
    try {
      const { data, error } = await supabase
        .from("photos")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) {
        console.error("Error fetching photos:", error.message);
      } else {
        setPhotos(data ?? []);
      }
    } catch (e) {
      console.error("Failed to fetch photos:", e);
    }
  };

  const setupNotifications = async () => {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("database-status", {
        name: "Database Status",
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    if (existingStatus !== "granted") {
      await Notifications.requestPermissionsAsync();
    }
  };

  const showUploadNotification = async (
    status: "success" | "failed",
    coordinate: Coordinates,
    title: string,
    message: string,
    detail?: string
  ) => {
    const coordinateText = formatCoordinate(coordinate);
    const isSuccess = status === "success";
    const body = `${message}\n${coordinateText}${
      detail ? `\nError: ${detail}` : ""
    }`;

    Alert.alert(isSuccess ? "Success" : "Upload failed", body);

    try {
      const { status: permissionStatus } =
        await Notifications.getPermissionsAsync();

      if (permissionStatus !== "granted") {
        return;
      }

      await Notifications.scheduleNotificationAsync({
        content: {
          title,
          body,
        },
        trigger:
          Platform.OS === "android" ? { channelId: "database-status" } : null,
      });
    } catch (notificationError) {
      console.error("Notification error:", notificationError);
    }
  };

  const failUpload = async (
    coordinate: Coordinates,
    title: string,
    message: string,
    detail?: string
  ) => {
    const statusMessage = `${message}${detail ? ` ${detail}` : ""}`;
    setUploadStatus(statusMessage);
    await showUploadNotification("failed", coordinate, title, message, detail);
  };

  useEffect(() => {
    setupNotifications();
    fetchPhotos();
  }, []);

  // ── Map helpers (unchanged) ───────────────────────────────────
  const changeMarkerPosition = (coordinate: Coordinates): void => {
    setLocation(coordinate);
  };

  const handleMapMessage = (event: WebViewMessageEvent): void => {
    try {
      const coordinate = JSON.parse(event.nativeEvent.data) as Coordinates;

      if (
        typeof coordinate.latitude === "number" &&
        typeof coordinate.longitude === "number"
      ) {
        changeMarkerPosition(coordinate);
      }
    } catch (error) {
      console.error("Map message error:", error);
    }
  };

  const getLocation = async (): Promise<void> => {
    setLoadingLocation(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();

      if (status !== "granted") {
        Alert.alert("Permission denied", "Permission to access location was denied");
        return;
      }

      // Try live GPS first, fall back to last known location
      let loc: Location.LocationObject | null = null;
      try {
        loc = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
      } catch {
        // GPS unavailable — try cached/last-known position
        loc = await Location.getLastKnownPositionAsync();
      }

      if (!loc) {
        Alert.alert(
          "Location unavailable",
          "Could not determine your location. Please enable GPS/Location Services on your device and try again."
        );
        return;
      }

      setLocation({
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
      });
    } catch (err: any) {
      console.error("Location error:", err);
      Alert.alert("Location error", err.message ?? "Could not get location.");
    } finally {
      setLoadingLocation(false);
    }
  };

  // ── Take Photo & Upload ───────────────────────────────────────
  const takePhotoAndUpload = async () => {
    if (!location) {
      Alert.alert("Location required", "Get your location first before taking a photo.");
      return;
    }

    setUploadStatus("Meminta izin kamera...");

    // Request camera permission
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== "granted") {
      setUploadStatus("Izin kamera ditolak.");
      Alert.alert("Permission denied", "Camera permission is required to take photos.");
      return;
    }

    setUploadStatus("Membuka kamera...");

    let result: ImagePicker.ImagePickerResult;

    try {
      // Launch camera
      result = await withTimeout(
        ImagePicker.launchCameraAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
          quality: 0.7,
        }),
        "Membuka kamera",
        "Kamera tidak mengembalikan hasil. Coba tutup aplikasi lalu buka lagi. Jika masih terjadi di development build, rebuild EAS diperlukan karena permission/config native kamera berubah."
      );
    } catch (err: unknown) {
      await failUpload(
        location,
        "Kamera gagal",
        "Kamera gagal dibuka atau tidak mengembalikan hasil.",
        getErrorMessage(err)
      );
      return;
    }

    setUploadStatus("Foto diterima dari kamera.");

    if (result.canceled || !result.assets || result.assets.length === 0) {
      setUploadStatus("Pengambilan foto dibatalkan.");
      return; // User cancelled
    }

    const asset = result.assets[0];
    setUploading(true);
    setUploadStatus("Menyiapkan foto untuk upload...");
    let uploadedFilePath: string | null = null;

    try {
      // Read file as base64
      setUploadStatus("Membaca file foto...");
      const base64 = await FileSystem.readAsStringAsync(asset.uri, {
        encoding: "base64",
      });

      if (!base64) {
        await failUpload(
          location,
          "File gagal",
          "Foto gagal dibaca dari kamera.",
          "Base64 file kosong."
        );
        return;
      }

      // Generate unique filename
      const fileName = `${Date.now()}.jpg`;
      const filePath = `public/${fileName}`;

      // Upload to Supabase Storage
      setUploadStatus("Mengupload foto ke Supabase Storage...");
      const { data: uploadData, error: uploadError } = await withTimeout(
        supabase.storage.from("photos").upload(filePath, decode(base64), {
          contentType: "image/jpeg",
          upsert: false,
        }),
        "Upload foto ke Supabase Storage"
      );

      if (uploadError) {
        await failUpload(
          location,
          "Storage gagal",
          "Foto gagal disimpan ke Supabase Storage.",
          uploadError.message
        );
        return;
      }

      uploadedFilePath = uploadData?.path ?? null;

      if (!uploadedFilePath) {
        await failUpload(
          location,
          "Storage gagal",
          "Foto gagal disimpan ke Supabase Storage.",
          "Supabase tidak mengembalikan path file setelah upload."
        );
        return;
      }

      // Get public URL
      const { data: urlData } = supabase.storage
        .from("photos")
        .getPublicUrl(uploadedFilePath);

      const imageUrl = urlData.publicUrl;

      if (!imageUrl) {
        await failUpload(
          location,
          "Storage gagal",
          "Foto berhasil diupload, tetapi URL publik gagal dibuat.",
          `Path: ${uploadedFilePath}`
        );
        return;
      }

      // Insert record into photos table
      setUploadStatus("Menyimpan metadata foto ke database...");
      const { error: insertError } = await withTimeout(
        supabase.from("photos").insert({
          image_url: imageUrl,
          latitude: location.latitude,
          longitude: location.longitude,
        }),
        "Insert data ke database Supabase"
      );

      if (insertError) {
        await failUpload(
          location,
          "Database gagal",
          "Foto tersimpan di Storage, tetapi data gagal masuk ke database.",
          insertError.message
        );
        return;
      }

      await showUploadNotification(
        "success",
        location,
        "Upload berhasil",
        "Foto berhasil disimpan dan data berhasil masuk ke database."
      );
      setUploadStatus("Upload berhasil. Foto dan data tersimpan.");
      fetchPhotos(); // Refresh the list
    } catch (err: unknown) {
      console.error("Upload error:", err);
      await failUpload(
        location,
        uploadedFilePath ? "Database gagal" : "Upload gagal",
        uploadedFilePath
          ? "Foto tersimpan di Storage, tetapi proses database gagal."
          : "Foto gagal disimpan ke Supabase Storage.",
        getErrorMessage(err)
      );
    } finally {
      setUploading(false);
    }
  };

  // ── Render ────────────────────────────────────────────────────
  const renderPhotoItem = ({ item }: { item: PhotoRecord }) => (
    <View style={styles.photoCard}>
      <Image source={{ uri: item.image_url }} style={styles.photoImage} />
      <View style={styles.photoInfo}>
        <Text style={styles.photoCoord}>
          📍 {item.latitude.toFixed(6)}, {item.longitude.toFixed(6)}
        </Text>
        <Text style={styles.photoDate}>
          🕒 {new Date(item.created_at).toLocaleString()}
        </Text>
      </View>
    </View>
  );

  return (
    <View style={styles.container}>
      <StatusBar style="auto" />

      {!location ? (
        <View style={styles.center}>
          <Text style={styles.title}>📸 GeoPhoto</Text>
          <Text style={styles.subtitle}>
            Capture photos with geolocation and save to Supabase
          </Text>
          <View style={{ marginTop: 16 }}>
            <Button
              title={loadingLocation ? "Getting Location…" : "Get Geo Location"}
              onPress={getLocation}
              disabled={loadingLocation}
            />
          </View>
          {loadingLocation && (
            <ActivityIndicator size="small" color="#2563eb" style={{ marginTop: 12 }} />
          )}
        </View>
      ) : (
        <>
          <WebView
            style={styles.map}
            source={{ html: createMapHtml(location) }}
            originWhitelist={["*"]}
            javaScriptEnabled
            domStorageEnabled
            onMessage={handleMapMessage}
          />

          <View style={styles.info}>
            <Text>Latitude: {location.latitude}</Text>
            <Text>Longitude: {location.longitude}</Text>

            <View style={styles.buttonRow}>
              <View style={styles.buttonWrapper}>
                <Button title="Refresh Location" onPress={getLocation} />
              </View>
              <View style={styles.buttonWrapper}>
                <Button
                  title={uploading ? "Uploading…" : "📷 Take Photo"}
                  onPress={takePhotoAndUpload}
                  disabled={uploading}
                  color="#16a34a"
                />
              </View>
            </View>

            {uploading && (
              <ActivityIndicator
                size="small"
                color="#2563eb"
                style={{ marginTop: 8 }}
              />
            )}
            {uploadStatus && (
              <Text style={styles.uploadStatus}>{uploadStatus}</Text>
            )}

            <Text style={styles.sectionTitle}>Saved Photos</Text>

            <FlatList
              data={photos}
              keyExtractor={(item) => item.id.toString()}
              renderItem={renderPhotoItem}
              ListEmptyComponent={
                <Text style={styles.emptyText}>
                  No photos yet. Take one to get started!
                </Text>
              }
              contentContainerStyle={{ paddingBottom: 24 }}
            />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  title: {
    fontSize: 28,
    fontWeight: "bold",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    color: "#666",
    textAlign: "center",
  },
  map: {
    height: height * 0.4,
    width: "100%",
  },
  info: {
    flex: 1,
    width: "100%",
    padding: 16,
    backgroundColor: "#fff",
  },
  buttonRow: {
    flexDirection: "row",
    marginTop: 8,
    gap: 8,
  },
  buttonWrapper: {
    flex: 1,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginTop: 16,
    marginBottom: 8,
  },
  photoCard: {
    flexDirection: "row",
    backgroundColor: "#f9fafb",
    borderRadius: 10,
    marginBottom: 10,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  photoImage: {
    width: 80,
    height: 80,
  },
  photoInfo: {
    flex: 1,
    padding: 10,
    justifyContent: "center",
  },
  photoCoord: {
    fontSize: 12,
    color: "#374151",
  },
  photoDate: {
    fontSize: 11,
    color: "#6b7280",
    marginTop: 4,
  },
  emptyText: {
    color: "#9ca3af",
    textAlign: "center",
    marginTop: 12,
  },
  uploadStatus: {
    color: "#374151",
    fontSize: 12,
    marginTop: 8,
  },
});
