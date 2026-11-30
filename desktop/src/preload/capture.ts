import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, type CaptureApi, type CaptureInit } from '../shared/ipc';

const api: CaptureApi = {
  onInit: (listener) => {
    ipcRenderer.once(CHANNELS.captureInit, (_e, init: CaptureInit) => listener(init));
  },
  finish: (rect) => ipcRenderer.send(CHANNELS.captureFinish, rect),
};

contextBridge.exposeInMainWorld('capture', api);
