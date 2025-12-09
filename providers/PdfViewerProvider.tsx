import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Dimensions,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  Platform,
} from 'react-native';
import { Asset } from 'expo-asset';
import { WebView } from 'react-native-webview';
import { readAsStringAsync } from 'expo-file-system';
import * as ScreenCapture from 'expo-screen-capture'; // Added import

import { preparePdfViewerAssets } from '../utils/pdfViewerAssets';

type PreviewImageSource = number;

interface PreviewData {
  title: string;
  imageAssets?: readonly PreviewImageSource[];
  pdfAsset?: number;
}

interface PdfViewerContextProps {
  openPreview: (data: PreviewData) => void;
  closePreview: () => void;
}

const PdfViewerContext = createContext<PdfViewerContextProps>({
  openPreview: () => {},
  closePreview: () => {},
});

const { width } = Dimensions.get('window');
const isWeb = Platform.OS === 'web';
const webIframeStyle: React.CSSProperties = {
  width: '100%',
  height: '100%',
  border: 'none',
};

const WEB_PDF_LIB_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.7.107/pdf.min.js';
const WEB_PDF_WORKER_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.7.107/pdf.worker.min.js';

const arrayBufferToBase64 = (buffer: ArrayBuffer) => {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const length = bytes.byteLength;
  for (let i = 0; i < length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
};

const readPdfAssetAsBase64 = async (source: string) => {
  if (isWeb) {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`Failed to fetch PDF (${response.status})`);
    const buffer = await response.arrayBuffer();
    return arrayBufferToBase64(buffer);
  }

  return readAsStringAsync(source, { encoding: 'base64' });
};

const buildWebViewerHtml = (pdfDataUrl: string) => String.raw`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>PDF Preview</title>
    <style>
      html,
      body {
        margin: 0;
        padding: 0;
        background: #000;
        color: #fff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        min-height: 100vh;
      }

      body {
        display: flex;
        justify-content: center;
      }

      #viewer {
        width: 100%;
        max-width: 960px;
        box-sizing: border-box;
        padding: 20px 12px 64px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
      }

      .page {
        width: 100%;
        background: #111;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
        border-radius: 6px;
        overflow: hidden;
      }

      canvas {
        width: 100%;
        height: auto;
        display: block;
        background: #fff;
      }

      .message {
        width: 100%;
        padding: 40px 24px;
        text-align: center;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.05);
        color: #bbb;
        font-size: 16px;
        line-height: 22px;
      }

      .message--error {
        color: #ff7b7b;
        background: rgba(255, 0, 0, 0.1);
      }

      ::-webkit-scrollbar {
        width: 8px;
      }

      ::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.25);
        border-radius: 4px;
      }
    </style>
  </head>
  <body>
    <div id="viewer">
      <div id="placeholder" class="message">Loading preview…</div>
    </div>

    <script src="${WEB_PDF_LIB_SRC}"></script>
    <script>
      const pdfData = ${JSON.stringify(pdfDataUrl)};
      const viewer = document.getElementById('viewer');
      const placeholder = document.getElementById('placeholder');
      const postMessage = (type, detail) => {
        if (window.parent && window.parent !== window && window.parent.postMessage) {
          window.parent.postMessage(JSON.stringify({ type, detail }), '*');
        }
      };

      const showError = (message) => {
        if (placeholder) {
          placeholder.textContent = message;
          placeholder.className = 'message message--error';
        }
        postMessage('error', { message });
      };

      const toUint8Array = (dataUrl) => {
        const base64 = dataUrl.split(',')[1] || '';
        const raw = atob(base64);
        const length = raw.length;
        const bytes = new Uint8Array(length);
        for (let i = 0; i < length; i += 1) {
          bytes[i] = raw.charCodeAt(i);
        }
        return bytes;
      };

      const renderPage = async (pdf, pageNumber) => {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1.4 });
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', { alpha: false });
        const outputScale = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = '100%';
        canvas.style.height = 'auto';
        context.scale(outputScale, outputScale);
        await page.render({ canvasContext: context, viewport }).promise;
        const pageContainer = document.createElement('div');
        pageContainer.className = 'page';
        pageContainer.appendChild(canvas);
        viewer.appendChild(pageContainer);
        postMessage('pageRendered', { pageNumber });
      };

      const load = async () => {
        if (!window['pdfjsLib']) {
          showError('Unable to load the PDF renderer.');
          return;
        }

        const pdfjsLib = window['pdfjsLib'];
        pdfjsLib.GlobalWorkerOptions.workerSrc = '${WEB_PDF_WORKER_SRC}';

        try {
          const loadingTask = pdfjsLib.getDocument({ data: toUint8Array(pdfData) });
          const pdf = await loadingTask.promise;
          if (placeholder && placeholder.parentElement) {
            placeholder.parentElement.removeChild(placeholder);
          }

          postMessage('loaded', { pages: pdf.numPages });

          for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
            await renderPage(pdf, pageNumber);
          }
        } catch (error) {
          console.error('[PDF] Failed to render', error);
          showError('Unable to display PDF.');
        }
      };

      load();
    </script>
  </body>
</html>`;

export const usePdfViewer = () => useContext(PdfViewerContext);

export const PdfViewerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [visible, setVisible] = useState(false);
  const [previewData, setPreviewData] = useState<PreviewData | null>(null);
  const [viewerConfig, setViewerConfig] = useState<{ uri: string; pdfDataUrl: string } | null>(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [webPdfDataUrl, setWebPdfDataUrl] = useState<string | null>(null);
  const webViewerHtml = useMemo(() => {
    if (!webPdfDataUrl) return null;
    return buildWebViewerHtml(webPdfDataUrl);
  }, [webPdfDataUrl]);

  const openPreview = (data: PreviewData) => {
    setPreviewData(data);
    setVisible(true);
  };

  const closePreview = () => {
    setVisible(false);
    setPreviewData(null);
    setViewerConfig(null);
    setPdfError(null);
    setIsLoadingPdf(false);
    setWebPdfDataUrl(null);
  };

  // Effect for screen capture prevention
  useEffect(() => {
    if (!isWeb) { // Only apply on non-web platforms
      if (visible) {
        ScreenCapture.preventScreenCaptureAsync()
          .then(() => console.log('Screen capture prevention activated.'))
          .catch(error => console.warn('Failed to activate screen capture prevention:', error));
      } else {
        ScreenCapture.allowScreenCaptureAsync()
          .then(() => console.log('Screen capture prevention deactivated.'))
          .catch(error => console.warn('Failed to deactivate screen capture prevention:', error));
      }
    }
  }, [visible, isWeb]); // Re-run when 'visible' or 'isWeb' changes

  useEffect(() => {
    let isActive = true;

    const loadPdfAsync = async () => {
      if (!previewData?.pdfAsset) {
        setViewerConfig(null);
        setWebPdfDataUrl(null);
        setPdfError(null);
        setIsLoadingPdf(false);
        return;
      }

      setIsLoadingPdf(true);
      setPdfError(null);
      setViewerConfig(null);
      setWebPdfDataUrl(null);

      try {
        const pdfAsset = Asset.fromModule(previewData.pdfAsset);
        await pdfAsset.downloadAsync();
        const pdfSource = pdfAsset.localUri ?? pdfAsset.uri;
        if (!pdfSource) throw new Error('PDF asset unavailable');

        const pdfBase64 = await readPdfAssetAsBase64(pdfSource);
        const pdfDataUrl = `data:application/pdf;base64,${pdfBase64}`;

        if (isWeb) {
          if (isActive) setWebPdfDataUrl(pdfDataUrl);
          return;
        }

        const htmlPath = await preparePdfViewerAssets();

        if (isActive) setViewerConfig({ uri: htmlPath, pdfDataUrl });
      } catch (error) {
        console.error('Failed to load PDF preview', error);
        if (isActive) {
          setPdfError('Unable to load preview');
          setViewerConfig(null);
          setWebPdfDataUrl(null);
        }
      } finally {
        if (isActive) setIsLoadingPdf(false);
      }
    };

    loadPdfAsync();
    return () => {
      isActive = false;
    };
  }, [previewData?.pdfAsset, isWeb]);

  const hasImages = useMemo(
    () => Boolean(previewData?.imageAssets && previewData.imageAssets.length > 0),
    [previewData?.imageAssets]
  );

  const injectedPdfScript = useMemo(() => {
    if (!viewerConfig) return undefined;
    const payload = JSON.stringify(viewerConfig.pdfDataUrl);
    return `window.__PDF_DATA__ = ${payload}; true;`;
  }, [viewerConfig]);

  return (
    <PdfViewerContext.Provider value={{ openPreview, closePreview }}>
      {children}

      <Modal visible={visible} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.header}>
            <Text style={styles.title}>{previewData?.title ?? ''}</Text>
            <TouchableOpacity onPress={closePreview} accessibilityRole="button">
              <Text style={styles.closeButton}>×</Text>
            </TouchableOpacity>
          </View>

          {previewData?.pdfAsset ? (
            <View style={styles.pdfWrapper}>
              {isLoadingPdf ? (
                <ActivityIndicator color="#ffffff" size="large" style={styles.loader} />
              ) : isWeb ? (
                webViewerHtml ? (
                  <View style={styles.webPdfContainer}>
                    <iframe
                      title={`PDF preview${previewData?.title ? `: ${previewData.title}` : ''}`}
                      srcDoc={webViewerHtml}
                      style={webIframeStyle}
                      sandbox="allow-scripts allow-same-origin"
                      onContextMenu={(event) => event.preventDefault()}
                    />
                  </View>
                ) : (
                  <View style={styles.pdfError}>
                    <Text style={styles.pdfErrorText}>{pdfError ?? 'Preview unavailable'}</Text>
                  </View>
                )
              ) : viewerConfig ? (
                <WebView
                  originWhitelist={['*']}
                  style={styles.webView}
                  source={{ uri: viewerConfig.uri }}
                  injectedJavaScriptBeforeContentLoaded={injectedPdfScript}
                  key={previewData?.pdfAsset ?? 'pdf-viewer'}
                  allowFileAccess
                  allowFileAccessFromFileURLs
                  allowUniversalAccessFromFileURLs
                  mixedContentMode="always"
                  javaScriptEnabled
                  domStorageEnabled
                  onMessage={({ nativeEvent }) => {
                    try {
                      const payload = JSON.parse(nativeEvent.data);
                      if (payload?.type === 'error') {
                        setPdfError('Unable to load preview');
                        setViewerConfig(null);
                      }
                      console.log('[PDF viewer]', payload);
                    } catch (parseError) {
                      console.log('[PDF viewer]', nativeEvent.data);
                    }
                  }}
                  onError={({ nativeEvent }) => {
                    console.error('WebView error while loading PDF', nativeEvent);
                    setPdfError('Unable to load preview');
                    setViewerConfig(null);
                  }}
                  onHttpError={({ nativeEvent }) => {
                    console.error('WebView HTTP error while loading PDF', nativeEvent);
                    setPdfError('Unable to load preview');
                    setViewerConfig(null);
                  }}
                />
              ) : (
                <View style={styles.pdfError}>
                  <Text style={styles.pdfErrorText}>{pdfError ?? 'Preview unavailable'}</Text>
                </View>
              )}
            </View>
          ) : hasImages ? (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollContent}>
              {previewData?.imageAssets?.map((imgSrc, index) => (
                <View key={index} style={styles.page}>
                  <Image source={imgSrc} style={styles.image} resizeMode="contain" />
                  <Text style={styles.pageNumber}>Page {index + 1}</Text>
                </View>
              ))}
            </ScrollView>
          ) : (
            <View style={styles.pdfError}>
              <Text style={styles.pdfErrorText}>Preview unavailable</Text>
            </View>
          )}
        </View>
      </Modal>
    </PdfViewerContext.Provider>
  );
};

const styles = StyleSheet.create({
  modalContainer: {
    flex: 1,
    backgroundColor: '#000',
    paddingTop: 24,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 12,
    alignItems: 'center',
  },
  title: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '600',
  },
  closeButton: {
    color: '#fff',
    fontSize: 26,
    lineHeight: 26,
  },
  pdfWrapper: {
    flex: 1,
    marginTop: 12,
  },
  webPdfContainer: {
    flex: 1,
    backgroundColor: '#000',
  },
  webView: {
    flex: 1,
    backgroundColor: '#000',
  },
  loader: {
    marginTop: 40,
  },
  pdfError: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  pdfErrorText: {
    color: '#fff',
    fontSize: 14,
    textAlign: 'center',
  },
  scrollContent: {
    paddingTop: 16,
    paddingBottom: 80,
    alignItems: 'center',
  },
  page: {
    width,
    alignItems: 'center',
    backgroundColor: '#000',
    borderRadius: 0,
    paddingVertical: 0,
    marginBottom: -2,
    overflow: 'hidden',
  },
  image: {
    width: '100%',
    height: undefined,
    aspectRatio: 0.707,
    resizeMode: 'contain',
    marginBottom: -2,
  },

  pageNumber: {
    color: '#bbb',
    fontSize: 12,
    marginTop: 8,
  },
});

export default PdfViewerProvider;
