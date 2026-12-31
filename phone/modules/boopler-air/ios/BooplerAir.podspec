Pod::Spec.new do |s|
  s.name           = 'BooplerAir'
  s.version        = '1.0.0'
  s.summary        = 'Finds a new Boopler over Bluetooth, talks to him, and plays the sound that he checks.'
  s.description    = s.summary
  s.author         = 'Boopler'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.swift"
  s.frameworks = 'AccessorySetupKit', 'AVFoundation', 'CoreBluetooth'
  # Not a PNG: those are large files, and a Mac without Git LFS would only get a pointer instead of the picture.
  s.resources = ['boopler.webp']
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
