/** `data/*.yaml`, checked and joined at build time by the plugin in `tools/site-data/`. */
declare module 'virtual:building-data' {
  const data: import('./types').BuildingData;
  export default data;
}
