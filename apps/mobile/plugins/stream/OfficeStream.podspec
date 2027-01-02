Pod::Spec.new do |s|
  s.name = 'OfficeStream'
  s.version = '1.0.0'
  s.summary = 'Offline incremental Japanese captions'
  s.homepage = 'https://alphacephei.com/vosk/'
  s.license = 'Apache-2.0'
  s.author = 'AI Office'
  s.platform = :ios, '16.0'
  s.source = { :path => '.' }
  s.source_files = 'OfficeStream.m', 'Vosk-API.h'
  s.private_header_files = 'Vosk-API.h'
  s.resources = 'vosk-model-small-ja-0.22'
  s.vendored_frameworks = 'libvosk.xcframework'
  s.frameworks = 'Accelerate'
  s.library = 'c++'
  s.dependency 'React-Core'
end
