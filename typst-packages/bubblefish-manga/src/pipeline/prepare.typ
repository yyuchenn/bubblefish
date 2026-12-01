// Shared token pipeline for full-page layout, previews and ruby text.
#import "classify.typ": apply-classifiers
#import "flatten.typ": flatten
#import "transform.typ": apply-transforms

#let prepare(body, config) = {
  let flat = flatten(body, config)
  apply-classifiers(apply-transforms(flat, config), config)
}
