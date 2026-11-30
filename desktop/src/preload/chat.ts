import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS, type FloatApi, type MainEvent } from '../shared/ipc';

/** The only API the chat window gets. Each call is a fixed channel; the main process validates every argument. */
const api: FloatApi = {
  getState: () => ipcRenderer.invoke(CHANNELS.getState),
  saveSettings: (patch) => ipcRenderer.invoke(CHANNELS.saveSettings, patch),
  setApiKey: (key) => ipcRenderer.invoke(CHANNELS.setApiKey, key),
  deleteApiKey: () => ipcRenderer.invoke(CHANNELS.deleteApiKey),
  listModels: () => ipcRenderer.invoke(CHANNELS.listModels),
  testConnection: () => ipcRenderer.invoke(CHANNELS.testConnection),
  send: (requestId, turns) => ipcRenderer.invoke(CHANNELS.send, requestId, turns),
  cancel: (requestId) => ipcRenderer.invoke(CHANNELS.cancel, requestId),
  captureArea: () => ipcRenderer.invoke(CHANNELS.captureArea),
  copyText: (text) => ipcRenderer.invoke(CHANNELS.copyText, text),
  insertAnswer: (text, confirm) => ipcRenderer.invoke(CHANNELS.insertAnswer, text, confirm),
  clearTarget: () => ipcRenderer.invoke(CHANNELS.clearTarget),
  hideWindow: () => ipcRenderer.invoke(CHANNELS.hideWindow),
  readMoodle: () => ipcRenderer.invoke(CHANNELS.readMoodle),
  solveMoodle: (pageId, questionId, context) => ipcRenderer.invoke(CHANNELS.solveMoodle, pageId, questionId, context),
  prepareMoodle: (pageId, questionId) => ipcRenderer.invoke(CHANNELS.prepareMoodle, pageId, questionId),
  applyMoodle: (replyId) => ipcRenderer.invoke(CHANNELS.applyMoodle, replyId),
  cancelMoodle: () => ipcRenderer.invoke(CHANNELS.cancelMoodle),
  onEvent: (listener) => {
    const wrapped = (_e: IpcRendererEvent, event: MainEvent): void => listener(event);
    ipcRenderer.on(CHANNELS.event, wrapped);
    return () => ipcRenderer.removeListener(CHANNELS.event, wrapped);
  },
};

contextBridge.exposeInMainWorld('floatai', api);
