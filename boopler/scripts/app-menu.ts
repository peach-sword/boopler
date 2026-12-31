/** How the software stands in the app menu of a Linux desktop, for the folder that it's in. */
export const inAppMenu = (folder: string) => `[Desktop Entry]
Type=Application
Name=Boopler
Comment=Your Booplers, and what they're up to
Comment[de]=Deine Boopler, und was sie so machen
Exec="${folder}/boopler"
Icon=boopler
Terminal=false
Categories=Utility;
StartupWMClass=boopler
`;
