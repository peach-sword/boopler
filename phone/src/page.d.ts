// Metro gives a number for a file that's packed with the app.
declare module "*.html" {
  const file: number;
  export default file;
}
