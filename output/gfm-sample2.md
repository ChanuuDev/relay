# 3D와 지도

```stl
solid pyramid
  facet normal 0 0 -1
    outer loop
      vertex 0 0 0
      vertex 1 0 0
      vertex 1 1 0
    endloop
  endfacet
  facet normal 0 0 -1
    outer loop
      vertex 0 0 0
      vertex 1 1 0
      vertex 0 1 0
    endloop
  endfacet
  facet normal 0 -1 1
    outer loop
      vertex 0 0 0
      vertex 0.5 0.5 1
      vertex 1 0 0
    endloop
  endfacet
  facet normal 1 0 1
    outer loop
      vertex 1 0 0
      vertex 0.5 0.5 1
      vertex 1 1 0
    endloop
  endfacet
  facet normal 0 1 1
    outer loop
      vertex 1 1 0
      vertex 0.5 0.5 1
      vertex 0 1 0
    endloop
  endfacet
  facet normal -1 0 1
    outer loop
      vertex 0 1 0
      vertex 0.5 0.5 1
      vertex 0 0 0
    endloop
  endfacet
endsolid pyramid
```

```topojson
{"type":"Topology","transform":{"scale":[0.001,0.001],"translate":[126.8,37.4]},"objects":{"area":{"type":"GeometryCollection","geometries":[{"type":"Polygon","arcs":[[0]],"properties":{"name":"구역"}},{"type":"Point","coordinates":[178,166],"properties":{"name":"시청"}}]}},"arcs":[[[0,0],[300,0],[0,250],[-300,0],[0,-250]]]}
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/theme-dark-black">
  <img src="https://img.shields.io/badge/theme-light-white" alt="theme">
</picture>

잘못된 수식 $\frac{1}{$ 와 정상 $a_1$
